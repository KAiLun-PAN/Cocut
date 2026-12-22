// The base transcript and artwork stay linked to the original performance.
// Subtitle overrides live in source frames so a subsequent V1 ripple or reorder
// moves only the attached lines. Repeated placements have independent keys.
function spanId(span, index) {
  return span.id || 's' + index
}
function cueKey(span, index, cue) {
  return spanId(span, index) + '@' + cue
}
function subtitlePosition(options, part) {
  if (part?.reset) return {}
  const position = { ...options.captionPosition }
  if (part?.x != null) position.x = part.x
  if (part?.y != null) position.y = part.y
  return position
}
// Preserve per-placement overrides across a V1 cut. Only children contiguous
// with their original placement inherit it, even if other shots reuse footage.
export function retimeSubtitles(options, edit, next) {
  if (!options.subtitleEdits) return
  const old = new Map(edit.spans.map((s, i) => [spanId(s, i), s]))
  const positions = new Map(next.map((s, i) => [s.id, i]))
  for (const [key, patch] of Object.entries(options.subtitleEdits)) {
    const [id, cue] = key.split('@')
    const index = positions.get(id)
    if (index == null) {
      delete options.subtitleEdits[key]
      continue
    }
    const before = old.get(id)
    if (!before) continue
    for (const dir of [-1, 1]) {
      let prior = next[index]
      for (let j = index + dir; next[j] && !old.has(next[j].id); j += dir) {
        const child = next[j]
        if (
          child.from < before.from ||
          child.to > before.to ||
          (dir < 0 ? child.to !== prior.from : child.from !== prior.to)
        )
          break
        if (child.from < patch.to && patch.from < child.to)
          options.subtitleEdits[child.id + '@' + cue] = structuredClone(patch)
        prior = child
      }
    }
  }
}
export function captionsFor(analysis, spans, options = {}) {
  const {
    cues,
    meta: { fps },
  } = analysis
  const round = (value) => Math.round(value * 1000) / 1000
  const captions = []
  const total = spans.reduce((n, s) => Math.max(n, s.at + s.to - s.from), 0)
  const changes = options.subtitleEdits
  for (const [index, span] of spans.entries()) {
    const shift = span.at - span.from
    for (const cue of cues) {
      const start = Math.max(span.from / fps, cue.start),
        end = Math.min(span.to / fps, cue.end)
      if (end - start < 0.04) continue
      const corrected = options.scriptCorrections !== false ? analysis.guidance?.edits?.[cue.id] : undefined
      const text = (options.edits?.[cue.id] ?? corrected ?? cue.text).trim()
      const base = { id: cue.id, start: round(start + shift / fps), end: round(end + shift / fps), text }
      const key = cueKey(span, index, cue.id)
      const patch = changes?.[key]
      if (!patch) {
        if (text) captions.push({ ...base, ...options.captionPosition })
        continue
      }
      for (const [piece, part] of patch.parts.entries()) {
        const value = part.text ?? text
        if (!value) continue
        const row = { ...base, text: value, ...subtitlePosition(options, part), subtitleKey: key, piece }
        if (part.start != null) {
          const a = Math.max(
            0,
            shift + Math.max(part.start, span.from > patch.from ? span.from : -Infinity)
          )
          const b = Math.min(total, shift + Math.min(part.end, span.to < patch.to ? span.to : Infinity))
          if (b <= a) continue
          row.start = a / fps
          row.end = b / fps
          row.exact = true
        }
        captions.push(row)
      }
    }
  }
  if (changes) {
    captions.sort((a, b) => a.start - b.start)
    for (let i = 1; i < captions.length; i++) {
      const a = captions[i - 1],
        b = captions[i]
      if ((a.exact || b.exact) && Math.round(a.end * fps) > Math.round(b.start * fps))
        throw Error('字幕不能重叠，请先移到空白处或裁短')
    }
  }
  return captions
}

// Mutate the caller's cloned options only. All entry points use the same
// half-open integer frame ranges and the same per-occurrence identity.
export function editSubtitle(options, edit, index, values) {
  const row = edit.captions[index]
  if (!row) throw Error('字幕已变化，请重新选择')
  const { text, x, y, all, reset, at, frames, split, remove } = values
  const positioned = x != null || y != null || reset
  if (all && positioned) {
    if (reset) delete options.captionPosition
    else {
      const pos = (options.captionPosition ??= {})
      if (x != null) pos.x = x
      if (y != null) pos.y = y
    }
    for (const patch of Object.values(options.subtitleEdits || {})) {
      for (const part of patch.parts) {
        if (reset || x != null) delete part.x
        if (reset || y != null) delete part.y
        delete part.reset
      }
    }
  }
  const simpleText =
    text != null &&
    !row.subtitleKey &&
    edit.storyboard?.style !== 'studio' &&
    edit.captions.filter((c) => c.id === row.id).length === 1
  if (simpleText) editCaption(options, row.id, text)
  if (
    !remove &&
    split == null &&
    at == null &&
    frames == null &&
    !(positioned && !all) &&
    (simpleText || text == null)
  )
    return

  const [n, d = 1] = String(edit.rate).split('/').map(Number)
  const fps = n / d
  const start = Math.round(row.start * fps)
  const end = Math.max(start + 1, Math.round(row.end * fps))
  const prior = row.subtitleKey?.split('@')[0]
  const k = edit.spans.findIndex((s, i) =>
    prior ? spanId(s, i) === prior : s.at <= start && start < s.at + s.to - s.from
  )
  const span = edit.spans[k]
  if (!span) throw Error('字幕关联的镜头已变化，请重新选择')
  const shift = span.from - span.at
  const key = row.subtitleKey ?? cueKey(span, k, row.id)
  const overrides = (options.subtitleEdits ??= {})
  const patch = (overrides[key] ??= { from: start + shift, to: end + shift, parts: [{}] })
  const piece = row.piece ?? 0
  const part = patch.parts[piece]
  if (!part) throw Error('字幕片段已变化，请重新选择')
  if (remove) {
    patch.parts.splice(piece, 1)
    return
  }
  if (!simpleText && text != null) part.text = text.trim().replace(/\s+/gu, ' ')
  if (!all && positioned) {
    if (reset) {
      delete part.x
      delete part.y
      part.reset = true
    } else {
      delete part.reset
      if (x != null) part.x = x
      if (y != null) part.y = y
    }
  }
  if (split != null) {
    if (!Number.isInteger(split) || split <= start || split >= end) throw Error('请将播放头移到字幕中间')
    patch.parts.splice(
      piece,
      1,
      { ...part, start: start + shift, end: split + shift },
      { ...part, start: split + shift, end: end + shift }
    )
  } else if (at != null || frames != null) {
    const a = at ?? start,
      b = a + (frames ?? end - start)
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b <= a || b > edit.frames)
      throw Error('字幕时间超出成片')
    part.start = a + shift
    part.end = b + shift
  }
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
  captionPosition: '全片字幕位置',
  subtitleEdits: '字幕片段',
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
