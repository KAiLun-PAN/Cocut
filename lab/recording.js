import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fps } from './web/core.js'

// Map logged operations back to output coordinates. A splice's time is a
// source time, while span.at is its position on the edited timeline.
export function eventPoint(p, e) {
  const lane = { scene: 'title', place: 'sub', splice: 'v1', bed: 'score', reframe: 'camera' }[e.action]
  const at = e.span?.at ?? e.shot?.at ?? Math.round(e.time * fps(p.rate))
  const target =
    e.action === 'asset'
      ? p.clips.find((c) => c.id === e.layer?.id)
      : lane && p.clips.find((c) => c.track === lane && c.at === at)
  if (!target) return
  const track = target.track
  const actor =
    { scene: '图文', place: '字幕', splice: '主剪', bed: '配乐', reframe: '镜头' }[e.action] ||
    (track.startsWith('a') ? '音频' : '动效')
  // Only the first splice introduces the main source. Subsequent cuts stay on the timeline.
  const pickup = e.action === 'asset' || e.action === 'bed' || (e.action === 'splice' && target.at === 0)
  return {
    actor,
    role: e.role,
    track,
    clip: target.id,
    ...(pickup && target.asset ? { pickup: target.asset } : {}),
    at: target.at,
    start: target.at,
    end: target.at + target.frames,
  }
}
export async function recordedPoints(dir, p) {
  const events = await readFile(join(dir, 'v' + (p.baseVersion ?? p.version), 'events.json'), 'utf8')
    .then(JSON.parse)
    .catch(() => [])
  const last = events.findLastIndex((e) => e.action === 'verified')
  if (last < 0) return []
  const start = events.findLastIndex((e, i) => i < last && e.action === 'verified') + 1
  return events
    .slice(start, last)
    .map((e) => eventPoint(p, e))
    .filter(Boolean)
    .slice(-1200)
}
