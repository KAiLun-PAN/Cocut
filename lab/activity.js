// Activity is transient. Neither a progress report nor a replay enters the edit queue.
import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { studio, studioSelection, save } from './studio.js'

export const activityInput = z
  .object({
    project: z.string().uuid(),
    version: z.number().int().positive(),
    selectionId: z.string().uuid(),
    actor: z.string().trim().min(1).max(32),
    clip: z.string().min(1).max(256),
    label: z.string().trim().min(1).max(64),
    frame: z.number().int().nonnegative().optional(),
    progress: z.number().min(0).max(1).optional(),
    operation: z.enum(['place', 'edit', 'generate']).optional(),
    done: z.boolean().optional(),
  })
  .strict()

export async function reportActivity(input) {
  const data = activityInput.parse(input)
  const ctx = await studio()
  const s = await studioSelection()
  if (ctx.p.id !== data.project || data.version !== ctx.p.version || s.selectionId !== data.selectionId)
    throw Error('选区或工程已变化')
  const item = s.items.find((i) => i.clip === data.clip)
  if (!item) throw Error('目标不在选区中')
  const { start, endExclusive } = item.timeline
  const source = ctx.p.clips.find((c) => c.id === data.clip)?.asset
  if (data.operation === 'place' && !ctx.p.assets.some((a) => a.id === source))
    throw Error('该片段没有对应素材')
  const at = data.frame ?? start
  if (at < start || at >= endExclusive) throw Error('坐标超出选区')
  const key = createHash('sha256')
    .update(data.selectionId + '\n' + data.actor)
    .digest('hex')
  const file = join(ctx.cache, 'activity', key + '.json')
  if (data.done) await rm(file, { force: true })
  else
    await save(file, {
      ...data,
      ...(data.operation === 'place' ? { pickup: source } : {}),
      track: item.trackId,
      at,
      start,
      end: endExclusive,
      updated: Date.now(),
    })
  return { ok: true }
}

export async function activeReports(ctx) {
  const folder = join(ctx.cache, 'activity')
  const files = await readdir(folder).catch((e) => {
    if (e.code === 'ENOENT') return []
    throw e
  })
  if (!files.length) return []
  const s = await studioSelection()
  const rows = await Promise.all(
    files
      .filter((f) => f.endsWith('.json'))
      .map(async (f) => {
        try {
          const row = JSON.parse(await readFile(join(folder, f), 'utf8'))
          if (
            s.selectionId &&
            row.selectionId === s.selectionId &&
            row.project === ctx.p.id &&
            row.version === ctx.p.version &&
            Date.now() - row.updated < 15000
          )
            return row
        } catch {}
      })
  )
  return rows
    .filter(Boolean)
    .sort((a, b) => b.updated - a.updated)
    .slice(0, 8)
}

// Use the exact selected intersection. A publish re-emits the entire edit list,
// which is not evidence that every clip is being edited by a separate agent.
export function editTargets(p, selected, edits, previous) {
  if (previous)
    return (
      previous.targets ||
      previous.changed
        .map((id) => {
          const clip = p.clips.find((c) => c.id === id)
          if (clip)
            return { clip: id, track: clip.track, start: clip.at, end: clip.at + clip.frames, at: clip.at }
        })
        .filter(Boolean)
    ).map((t) => ({ ...t, actor: '撤销', label: '恢复上版' }))
  return edits.map(({ id, values }) => {
    const item = selected.items.find((i) => i.clip === id)
    const { start, endExclusive: end } = item.timeline
    const actor =
      item.type === 'caption'
        ? '改字幕'
        : item.type === 'title'
          ? '改图文'
          : 'opacity' in values
            ? '不透明度 ' + Math.round(values.opacity * 100) + '%'
            : 'gain' in values
              ? '音量 ' + Math.round(values.gain * 100) + '%'
              : 'music' in values
                ? '切换配乐'
                : 'at' in values
                  ? '移动片段'
                  : 'frames' in values || 'from' in values
                    ? '裁切片段'
                    : '调整画面'
    return {
      actor,
      label: item.track + ' · ' + item.timeline.time,
      clip: id,
      track: item.trackId,
      at: start,
      start,
      end,
    }
  })
}

export function renderActivity(p, event, targets = []) {
  const checking = ['verify', 'verified'].includes(event?.action)
  const encoded = event?.action === 'render'
  const pct = encoded ? Number(event.label?.match(/(\d+)%/)?.[1]) : NaN
  const progress = Number.isFinite(pct) ? Math.min(1, pct / 100) : undefined
  const output = event?.frame ?? (checking ? p.frames : Math.floor((progress || 0) * p.frames))
  const head = {
    actor: checking ? '校验' : encoded ? '渲染' : '准备剪辑',
    track: 'ruler',
    at: Math.min(p.frames - 1, Math.max(0, output)),
    progress,
  }
  return [head, ...targets]
}
