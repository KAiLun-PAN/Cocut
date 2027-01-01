// UI-only commands. Resolve IDs and frame bounds from the current published
// edit. Never accept a replacement timeline or a client-supplied author.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { editSubtitle, retimeSubtitles } from '../public/changes.js'
import { checkLayers, cutAt, laneAccepts, primaryOf, retimeLayers } from '../public/multitrack.js'
import { editSchema } from '../lib/options.js'
import { defaultTrackOrder, reorderTracks } from '../lib/track-order.js'
import { sceneLang } from './web/scene.js'
const frame = z.number().int().nonnegative()
const layers = ['v2', 'v3', 'a2', 'a3']
export const gesture = z.discriminatedUnion('type', [
  z.object({ type: z.literal('split'), at: frame }).strict(),
  z.object({ type: z.literal('remove') }).strict(),
  z
    .object({ type: z.literal('trim'), from: frame, frames: frame.positive(), at: frame.optional() })
    .strict(),
  z.object({ type: z.literal('move'), at: frame, track: z.enum(layers).optional() }).strict(),
  z
    .object({
      type: z.literal('reorder'),
      order: z.array(z.enum(defaultTrackOrder)).min(1).max(defaultTrackOrder.length),
    })
    .strict(),
  z
    .object({
      type: z.literal('insert'),
      asset: z.string().min(1).max(128),
      track: z.enum(['v1', ...layers]),
      at: frame.max(1000000),
      from: frame.max(1000000),
      frames: frame.positive().max(1000000),
    })
    .strict(),
])

// A split assigns a fresh ID to one side. Until a scene can span disjoint
// placements, never silently replace half an edited graphic with its source.
// Parse once per operation, only when the edit really creates a cut.
export function sceneCutGuard(edit) {
  let bound
  return (id) => {
    if (!edit?.liteScene) return
    if (!bound) {
      const model = sceneLang.read(edit.liteScene)
      if (!model.ok) throw Error('无法读取画面元素，已停止分割')
      bound = new Set(model.scenes.filter((s) => s.elements.length).map((s) => s.opts.clip))
    }
    if (bound.has(id)) throw Error('分割会丢失可编辑元素，请调整整段或在片段边界操作')
  }
}

// Resolve a drag from the displayed asset list, never a client-supplied path,
// revision, duration or library ID. Validate before materializing a new asset.
export function checkInsert(s, op) {
  const { track, at, from, frames } = op
  const asset = s.p.assets.find((a) => a.id === op.asset)
  if (!asset) throw Error('素材或版本已变化，请刷新素材区')
  if (s.p.tracks.some((t) => t.id === track && t.locked)) throw Error('目标轨道已锁定')
  if (
    asset.kind === 'image'
      ? from !== 0
      : !Number.isSafeInteger(asset.frames) || from + frames > asset.frames
  )
    throw Error('所选范围超出素材时长')
  if (track === 'v1') {
    if (asset.id !== 'main') throw Error('主轨只能插入原片，其他画面请拖至 V2 或 V3')
    if (at > s.edit.frames) throw Error('插入点超出主轨')
  } else {
    if (!laneAccepts(asset.kind === 'audio' ? { ...asset, audio: true } : asset, track))
      throw Error('画面请拖到 V2 或 V3，音频请拖到 A2 或 A3')
    const rows = s.published.layers || []
    if (rows.length >= 64) throw Error('叠加片段已达上限')
    checkLayers([...rows, { track, at, from, frames }], s.edit.frames)
  }
  return asset
}

// A manually slid subtitle can now sit on the opposite side of the insertion
// from the spoken cue that owns it. Ripple the visible parts independently of
// that anchor. If the cut bisects the cue itself, retimeSubtitles and the
// ordinary per-shot clipping already handle both sides.
function rippleSubtitles(opts, edit, rows, at, frames) {
  const spans = new Map(edit.spans.map((r, i) => [r.id || 's' + i, r]))
  for (const [key, patch] of Object.entries(opts.subtitleEdits ?? {})) {
    const span = spans.get(key.split('@')[0])
    if (!span) continue
    const cut = span.from + at - span.at
    const within = cut > span.from && cut < span.to
    if (within && patch.from < cut && cut < patch.to) continue
    const shift = cut <= span.from || (within && patch.from >= cut) ? -frames : 0
    patch.parts = patch.parts.flatMap((part) => {
      if (part.start == null) return [part]
      const moved = (start, end, delta) => ({ ...part, start: start + delta, end: end + delta })
      if (part.end <= cut) return [moved(part.start, part.end, shift)]
      if (part.start >= cut) return [moved(part.start, part.end, shift + frames)]
      return [moved(part.start, cut, shift), moved(cut, part.end, shift + frames)]
    })
  }
  retimeSubtitles(opts, edit, rows)
}

function insertOptions(s, op, id) {
  const asset = checkInsert(s, op)
  const { track, at, from, frames } = op
  const opts = structuredClone(s.published)
  if (track !== 'v1') {
    const { studioId, revision } = asset
    if (!studioId || !Number.isSafeInteger(revision) || revision < 1) throw Error('素材版本不可用')
    const source = asset.insertSource ?? s.library?.items.find((item) => item.id === studioId)?.insertSource
    const media =
      track[0] === 'a' ? { gain: 1 } : { fit: track === 'v3' && source === 'main' ? 'pip' : 'contain' }
    const rows = (opts.layers ??= [])
    rows.push({ id, asset: studioId, revision, track, at, from, frames, follow: track !== 'a2', ...media })
    return editSchema.parse(opts)
  }

  const canSplit = sceneCutGuard(s.edit)
  const rows = primaryOf(s.edit)
  let index = s.edit.spans.findIndex((r) => at < r.at + r.to - r.from)
  if (index < 0) index = rows.length
  else if (at !== s.edit.spans[index].at) {
    const row = { ...rows[index], at: s.edit.spans[index].at }
    canSplit(row.id)
    rows.splice(index, 1, ...cutAt(row, at, 'part-' + randomUUID()))
    index++
  }
  // Only the two halves of the old shot inherit per-occurrence edits. Inserting
  // another use of the same source frames must not copy those overrides.
  rippleSubtitles(opts, s.edit, rows, at, frames)
  rows.splice(index, 0, { id, from, to: from + frames })
  opts.primary = rows
  if (opts.layers) {
    opts.layers = opts.layers.flatMap((c) => {
      if (c.follow === false || c.at + c.frames <= at) return [c]
      if (c.at >= at) return [{ ...c, at: c.at + frames }]
      canSplit(c.id)
      const [left, right] = cutAt(c, at, 'part-' + randomUUID())
      return [left, { ...right, at: at + frames }]
    })
    checkLayers(opts.layers, s.edit.frames + frames)
  }
  return editSchema.parse(opts)
}

export function manualOptions(s, selected, op, inserted) {
  if (op.type === 'insert') return insertOptions(s, op, inserted ?? 'clip-' + randomUUID())
  if (op.type === 'reorder') {
    const visible = s.p.tracks.filter((t) => !t.hidden).map((t) => t.id)
    if (visible.length !== op.order.length || !visible.every((id) => op.order.includes(id)))
      throw Error('轨道已变化，请按当前全部可见轨道重新排序')
    if (visible.every((id, i) => id === op.order[i])) throw Error('轨道顺序未变化')
    const trackOrder = reorderTracks(s.edit.trackOrder ?? s.published.trackOrder, op.order)
    return editSchema.parse({ ...s.published, trackOrder })
  }
  const item = selected.items[0]
  if (
    !item ||
    selected.items.length !== 1 ||
    item.locked ||
    item.timeline.start !== item.clipBounds.start ||
    item.timeline.endExclusive !== item.clipBounds.endExclusive
  )
    throw Error('请先点选一个完整片段')
  if (op.type === 'split') sceneCutGuard(s.edit)(item.clip)
  const main = item.trackId === 'v1'
  if (
    op.track &&
    (!layers.includes(item.trackId) || !layers.includes(op.track) || item.trackId[0] !== op.track[0])
  )
    throw Error('请拖至同类型的轨道')
  const opts = structuredClone(s.published)
  if (item.trackId === 'sub') {
    if (op.type === 'trim' && (!Number.isInteger(op.at) || op.from !== 0))
      throw Error('请指定字幕的起止位置')
    let index = item.metadata?.index
    const cue = item.metadata?.cue
    const rows = s.edit.captions || []
    if (index == null && cue != null && rows.filter((c) => c.id === cue).length === 1)
      index = rows.findIndex((c) => c.id === cue)
    if (!Number.isInteger(index) || !rows[index] || (cue != null && rows[index].id !== cue))
      throw Error('字幕已变化，请重新选择')
    const values =
      op.type === 'split'
        ? { split: op.at }
        : op.type === 'remove'
          ? { remove: true }
          : op.type === 'trim'
            ? { at: op.at, frames: op.frames }
            : { at: op.at }
    editSubtitle(opts, s.edit, index, values)
    return editSchema.parse(opts)
  }
  if (!main && !layers.includes(item.trackId)) throw Error('此轨道不支持剪切和移动')
  const rows = main ? primaryOf(s.edit) : opts.layers
  const index = rows.findIndex(
    (r) => r.id === item.clip && (main || (r.track === item.trackId && r.asset === item.asset))
  )
  if (index < 0) throw Error('片段已变动，请重新选择')
  const row = rows[index]
  const at = item.timeline.start
  if (op.type === 'split') {
    rows.splice(index, 1, ...cutAt({ ...row, at }, op.at, 'part-' + randomUUID()))
  } else if (op.type === 'remove') {
    if (main && rows.length === 1) throw Error('至少需要一个主视频片段')
    rows.splice(index, 1)
  } else if (op.type === 'trim') {
    if (main) Object.assign(row, { from: op.from, to: op.from + op.frames })
    else Object.assign(row, { at: op.at ?? at + op.from - row.from, from: op.from, frames: op.frames })
  } else if (main) {
    if (op.at > s.edit.frames) throw Error('目标超出主轨')
    // Drop into the nearest seam on the original timeline.
    const before = s.edit.spans.filter((r) => r.at + (r.to - r.from) / 2 < op.at).length
    rows.splice(index, 1)
    rows.splice(before > index ? before - 1 : before, 0, row)
  } else {
    row.at = op.at
    if (op.track) row.track = op.track
  }
  if (main) {
    retimeSubtitles(opts, s.edit, rows)
    opts.primary = rows
    if (opts.layers) opts.layers = retimeLayers(s.edit, rows, opts.layers)
  } else checkLayers(rows, s.edit.frames)
  return editSchema.parse(opts)
}

// Origin versions identify steps. Restoring does not create a new step.
export function historyStep(change, direction, version) {
  const past = change?.past?.slice() ?? (change && !change.undo ? [change.version] : [])
  const future = change?.future?.slice() ?? (change?.undo ? [change.previous] : [])
  if (!direction) return { past: [...past, version], future: [] }
  const [src, dst] = direction === 'undo' ? [past, future] : [future, past]
  const step = src.pop()
  if (!step) throw Error(direction === 'undo' ? '没有可撤销的修改' : '没有可重做的修改')
  dst.push(step)
  return { past, future, step }
}
