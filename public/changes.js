// Caption time is derived from the primary clip list both in the local
// preview and in the encoder. A repeated source span repeats its captions.
export function captionsFor(analysis, spans, options = {}) {
  const {
    cues,
    meta: { fps },
  } = analysis
  const round = (value) => Math.round(value * 1000) / 1000
  const captions = []
  for (const span of spans) {
    const shift = (span.at - span.from) / fps
    for (const cue of cues) {
      const start = Math.max(span.from / fps, cue.start),
        end = Math.min(span.to / fps, cue.end)
      if (end - start < 0.04) continue
      const corrected = options.scriptCorrections !== false ? analysis.guidance?.edits?.[cue.id] : undefined
      const text = (options.edits?.[cue.id] ?? corrected ?? cue.text).trim()
      if (text) captions.push({ id: cue.id, start: round(start + shift), end: round(end + shift), text })
    }
  }
  return captions
}

// Manual and assistant corrections use the same text and highlight rules.
export function editCaption(options, id, value) {
  const text = value.replace(/\s+/gu, ' ')
  options.edits ??= {}
  options.edits[id] = text
  const card = options.art?.find((c) => c.cue === id)
  if (card?.highlight && !text.includes(card.highlight) && !card.title?.includes(card.highlight))
    delete card.highlight
}

// A retake includes silent handles before and after the sentence. Neighboring
// automatic pause cuts may keep part of either handle. Restore the full spoken
// cue without also restoring those pauses or overriding an explicit cut.
export function verifyDecisions(analysis, after, changes) {
  const fps = analysis.meta.fps
  for (const { id, remove } of changes) {
    const proposal = after.proposals.find((p) => p.id === id)
    if (!proposal || !proposal.blocked !== remove) throw Error('剪点已变化或受保护，请先核对剪点')
    if (remove || after.spans.some((s) => s.from <= proposal.from && s.to >= proposal.to)) continue
    const cue = proposal.type === 'retake' && analysis.cues.find((c) => c.id === proposal.cue)
    const overlap = after.proposals.filter(
      (p) => !p.blocked && p.from < proposal.to && p.to > proposal.from
    )
    if (
      !cue ||
      !overlap.length ||
      overlap.some((p) => p.type !== 'pause') ||
      !after.spans.some(
        (s) => s.from <= Math.round(cue.start * fps) && s.to >= Math.round(cue.end * fps)
      ) ||
      !after.captions.some((c) => c.id === cue.id)
    )
      throw Error('这个区间与其他剪点重叠，请先核对剪点')
  }
}

// Three-way merge for a browser draft vs another tab or a new MCP revision.
// Keep positions and trim handles together. Gain or opacity is independent
// when both changes still refer to the same source and track.
const equal = (a, b) => {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b))
    return false
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]))
  )
}
const conflictNames = {
  primary: '主轨顺序',
  mode: '剪辑方式',
  target: '成片时长',
  pace: '节奏',
  style: '画面包装',
  voice: '原声处理',
  music: '配乐',
  sfx: '音效',
  camera: '近景',
  trim: '首尾裁剪',
  cuts: '手动剪点',
  dedupe: '重录处理',
  restore: '恢复片段',
  protect: '保护区间',
  burn: '压制字幕',
  scriptCorrections: '提词稿校对',
}
export function combineDraft(base = {}, mine = {}, other = {}, prefer = 'mine') {
  const conflicts = [],
    differences = []
  const resolve = (name, x, y, z) => {
    if (equal(x, y)) return z
    if (equal(x, z) || equal(y, z)) return y
    conflicts.push(name)
    differences.push({ name, mine: y, other: z })
    return prefer === 'mine' ? y : z
  }
  const result = {}
  const all = (...sets) => new Set(sets.flatMap((value) => Object.keys(value || {})))
  for (const key of all(base, mine, other)) {
    if (key === 'layers' || key === 'edits' || key === 'art') continue
    const value = resolve(conflictNames[key] || key, base[key], mine[key], other[key])
    if (value !== undefined) result[key] = value
  }
  const edits = {}
  for (const id of all(base.edits, mine.edits, other.edits)) {
    const v = resolve('第 ' + id + ' 句字幕', base.edits?.[id], mine.edits?.[id], other.edits?.[id])
    if (v !== undefined) edits[id] = v
  }
  if (Object.keys(edits).length) result.edits = edits
  const artRows = [base, mine, other].map((o) => new Map((o.art || []).map((a) => [a.cue, a])))
  const art = []
  for (const id of new Set(artRows.flatMap((r) => [...r.keys()]))) {
    const value = resolve('第 ' + id + ' 句动效', ...artRows.map((r) => r.get(id)))
    if (value) art.push(value)
  }
  if (art.length) result.art = art
  const rows = [base, mine, other].map((o) => new Map((o.layers || []).map((c) => [c.id, c])))
  const layers = []
  for (const id of new Set(rows.flatMap((r) => [...r.keys()]))) {
    const clips = rows.map((r) => r.get(id)),
      first = clips.find(Boolean)
    const name = first.track.toUpperCase() + ' 第 ' + first.at + ' 帧'
    if (
      clips.every(
        (c) => c && c.track === first.track && c.asset === first.asset && c.revision === first.revision
      )
    ) {
      const audio = first.track.startsWith('a')
      const field = audio ? 'gain' : 'opacity'
      const rest = clips.map(({ [field]: level, ...placement }) => placement)
      const placement = resolve(name, ...rest)
      const level = resolve(name + (audio ? ' · 音量' : ' · 不透明度'), ...clips.map((c) => c[field]))
      layers.push(level === undefined ? placement : { ...placement, [field]: level })
      continue
    }
    const value = resolve(name, ...clips)
    if (value) layers.push(value)
  }
  if (layers.length) result.layers = layers
  return { options: structuredClone(result), conflicts, differences }
}
