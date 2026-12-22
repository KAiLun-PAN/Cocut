// UI-only commands. Resolve IDs and frame bounds from the current published
// edit. Never accept a replacement timeline or a client-supplied author.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { editSubtitle, retimeSubtitles } from '../public/changes.js'
import { checkLayers, cutAt, primaryOf, retimeLayers } from '../public/multitrack.js'
import { editSchema } from '../lib/options.js'
const frame = z.number().int().nonnegative()
const layers = ['v2', 'v3', 'a2', 'a3']
export const gesture = z.discriminatedUnion('type', [
  z.object({ type: z.literal('split'), at: frame }).strict(),
  z.object({ type: z.literal('remove') }).strict(),
  z
    .object({ type: z.literal('trim'), from: frame, frames: frame.positive(), at: frame.optional() })
    .strict(),
  z.object({ type: z.literal('move'), at: frame, track: z.enum(layers).optional() }).strict(),
])
export function manualOptions(s, selected, op) {
  const item = selected.items[0]
  if (
    !item ||
    selected.items.length !== 1 ||
    item.locked ||
    item.timeline.start !== item.clipBounds.start ||
    item.timeline.endExclusive !== item.clipBounds.endExclusive
  )
    throw Error('请先点选一个完整片段')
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
