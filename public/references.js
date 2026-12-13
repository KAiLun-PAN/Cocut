// The browser and the MCP resource picker must agree on IDs and frame units.
// Never include local paths, session URLs, prompts or the contents of a file.
const kind = { image: '图片', video: '视频', audio: '音频' }
export const maxRefs = 128
export const maxCaptures = 4
export const maxImageLength = 400000
export const maxImageEdge = 1600
// The visible frame spans [n / fps, (n + 1) / fps). Use the same boundary
// for the agent's playhead and for a screenshot taken at that instant.
export function visibleFrame(seconds, fps, frames = Infinity) {
  return Math.max(0, Math.min(frames - 1, Math.floor(seconds * fps + 0.00001)))
}
export const captureNames = {
  cut: '成片画面',
  source: '原片画面',
  asset: '素材预览',
  review: '右侧面板',
  bin: '素材库',
  timeline: '时间线',
  editor: '剪辑台',
}
export function timeLabel(frame, fps) {
  return clock(frame / fps)
}
export function clock(seconds) {
  const ticks = Math.round(Math.max(0, seconds || 0) * 100)
  const two = (n) => String(n).padStart(2, '0')
  return two(Math.floor(ticks / 6000)) + ':' + two(Math.floor(ticks / 100) % 60) + '.' + two(ticks % 100)
}
export function referenceKey(ref) {
  if (!ref) return null
  if (ref.capture) return 'capture/' + ref.capture
  if (ref.decision) return 'decision/' + ref.decision
  if (ref.original) return 'source-caption/' + ref.cue
  if (ref.cue != null) return 'caption/' + ref.cue + '-' + ref.at
  if (ref.clip) return 'clip/' + ref.clip
  return 'asset/' + ref.asset
}
// Image bytes travel separately. A project snapshot, hook, URL or annotation
// can describe a crop without accidentally embedding a copy of the pixels.
export function captureRow(ref, fps) {
  const label = captureNames[ref.area]
  const title = label + (ref.at == null ? '' : ' ' + timeLabel(ref.at, fps))
  return {
    key: referenceKey(ref),
    ref,
    title,
    chip: title,
    detail: '截图 · ' + ref.width + ' × ' + ref.height,
  }
}
export function imageBlocks(refs, images = []) {
  return refs
    .filter((ref) => ref.capture)
    .map(({ capture }) => {
      const image = images.find((item) => item.capture === capture)
      if (!image) throw Error('截图已失效，请重新框选')
      return { type: 'image', mimeType: 'image/jpeg', data: image.data }
    })
}
// A floating inspector can outlive a chip, or point at another occurrence.
// Only expose its item while it agrees with the exact selection.
export function focusedSelection(refs, selection) {
  if (!selection) return null
  const key = referenceKey(selection)
  const match = refs.some(
    (r) =>
      r.asset === selection.asset &&
      referenceKey(r) === key &&
      ['at', 'track', 'frames', 'from'].every(
        (field) => selection[field] === undefined || r[field] === selection[field]
      )
  )
  return match ? selection : null
}
export function cueReference(cue, fps) {
  const at = Math.round(cue.start * fps)
  return {
    asset: 'main',
    cue: cue.id,
    track: 'sub',
    at,
    frames: Math.max(1, Math.round(cue.end * fps) - at),
  }
}
export function references({ state, draft, dirty = false }) {
  const a = state.analysis
  if (!a || !state.id) return []
  const rate = a.meta.rate,
    fps = a.meta.fps
  const items = new Map([
    [
      'main',
      {
        id: 'main',
        kind: 'video',
        name: state.demo ? '山色初晓' : state.name,
        revision: 1,
        status: 'ready',
      },
    ],
  ])
  for (const it of state.assets || []) items.set(it.id, it)
  const all = []
  function add(item, attrs = {}, description, start) {
    if (!item) return
    const ref = {
      project: state.id,
      version: state.version || 0,
      revision: state.revision || 0,
      asset: item.id,
      mediaRevision: item.revision,
      kind: item.kind,
      name: item.name,
      ...(item.codeName ? { codeName: item.codeName } : {}),
      status: item.status,
      rate,
      ...attrs,
      ...(dirty ? { unsaved: true } : {}),
    }
    const label = ref.cue != null ? (ref.original ? '原片字幕 ' : '字幕 ') + ref.cue : ref.name
    const time = ref.track ? timeLabel(ref.at, fps) + ' – ' + timeLabel(ref.at + ref.frames, fps) : ''
    const title = ref.decision
      ? '剪点 · ' + timeLabel(ref.from, fps)
      : ref.track
        ? (ref.cue != null ? label : ref.track.toUpperCase() + ' · ' + label) +
          '  ' +
          (start == null ? timeLabel(ref.at, fps) : clock(start))
        : label
    const detail =
      description ||
      [
        time || (item.id === 'main' ? '主片' : kind[item.kind] || '素材'),
        item.codeName,
        item.status === 'generating' ? '生成中' : '',
      ]
        .filter(Boolean)
        .join(' · ')
    const chip = ref.clip
      ? ref.track.toUpperCase() + ' ' + timeLabel(ref.at, fps) + ' · ' + ref.name
      : title
    all.push({ key: referenceKey(ref), ref, title, detail, chip })
  }
  for (const item of items.values()) add(item)
  for (const [i, s] of (draft?.spans || []).entries()) {
    const take = a.reel?.shots.find((t) => s.from >= t.pos && s.to <= t.pos + t.count)
    add(items.get(take?.asset || 'main'), {
      clip: s.id || 's' + i,
      track: 'v1',
      at: s.at,
      from: s.from - (take?.pos || 0),
      frames: s.to - s.from,
    })
  }
  for (const c of draft?.layers || []) {
    const item = items.get(c.asset)
    add(item, {
      clip: c.id,
      track: c.track,
      at: c.at,
      from: c.from,
      frames: c.frames,
      mediaRevision: c.revision || item?.revision,
    })
  }
  const retained = new Set()
  for (const cue of draft?.captions || []) {
    retained.add(cue.id)
    add(items.get('main'), cueReference(cue, fps), cue.text.slice(0, 96), cue.start)
  }
  for (const cue of a.cues || [])
    if (!retained.has(cue.id))
      add(
        items.get('main'),
        { ...cueReference(cue, fps), original: true },
        '已剪除 · 原片 ' + clock(cue.start) + ' – ' + clock(cue.end),
        cue.start
      )
  const seen = new Set()
  for (const p of draft?.proposals || []) {
    if (!p.id || seen.has(p.id) || p.to <= p.from || p.type === 'trim') continue
    seen.add(p.id)
    add(
      items.get('main'),
      { decision: p.id, from: p.from, frames: p.to - p.from, removed: !p.blocked },
      '原片 ' + timeLabel(p.from, fps) + ' – ' + timeLabel(p.to, fps) + ' · ' + (p.blocked || '已剪除')
    )
  }
  return all
}
// The transcript is indexed by original cue, whereas the timeline contains
// occurrences. A discarded line can only address its original recording and
// any explicit decision that removed it, never an unrelated replacement.
export function cueKeys(id, index) {
  const lines = index.filter((row) => row.ref.cue === id)
  const keys = lines.map((row) => row.key)
  const original = lines.find((row) => row.ref.original)?.ref
  if (original) {
    for (const row of index) {
      const r = row.ref
      if (
        r.decision &&
        r.removed &&
        r.from <= original.at &&
        r.from + r.frames >= original.at + original.frames
      )
        keys.push(row.key)
    }
  }
  return keys
}

export function searchRefs(index, query, selected, limit = 30) {
  const terms = query.normalize('NFKC').toLowerCase().trim().split(/\s+/)
  const results = index.filter((x) => {
    const text = [x.title, x.detail, x.key, x.ref.track].join(' ').normalize('NFKC').toLowerCase()
    return terms.every((t) => text.includes(t))
  })
  const here = results.findIndex((x) => x.key === selected)
  if (here > 0) results.unshift(results.splice(here, 1)[0])
  return results.slice(0, limit)
}

export function attachment({ ref, title, detail, chip }, selectionId, position) {
  // Avoid exposing unselected transcript or filenames as developer instructions.
  return {
    type: 'text',
    text: JSON.stringify({ cocut: ref, ...(typeof selectionId === 'string' ? { selectionId } : {}) }),
    _meta: {
      'openai/title': title,
      // Intermediate composition events (including IME input) are not
      // annotations. The model can read the selected cue when asked.
      'openai/description':
        ref.unsaved && ref.cue != null ? '字幕草稿 · ' + ref.frames + ' 帧' : detail || '可剪',
      // A group is one composer popover. Even equal media names should be
      // independently visible and removable when picked more than once.
      'openai/group': { title: (position ? position + ' · ' : '') + (chip || title) },
    },
  }
}
