import { captionsFor } from '../public/changes.js'
import { primarySpans, checkLayers } from '../public/multitrack.js'
// Source decisions use seconds. Final boundaries and the ripple map use integer frames.
export const round = (x) => Math.round(x * 1000) / 1000
export function stamp(t) {
  return new Date(Math.round(t * 1000)).toISOString().slice(11, 23).replace('.', ',')
}
export function srt(cues) {
  return (
    cues
      .map(({ start, end, text }, i) => [i + 1, stamp(start) + ' --> ' + stamp(end), text].join('\n'))
      .join('\n\n') + '\n'
  )
}
export function parseSrt(raw, duration) {
  if (!raw.trim()) return []
  if (raw.length > 2000000) throw Error('Subtitle file too large')
  const toTime = (v) => {
    const [h, m, s] = v.replace(',', '.').split(':').map(Number)
    return 3600 * h + 60 * m + s
  }
  const cues = raw
    .replace(/^\uFEFF/, '')
    .replace(/\r/g, '')
    .trim()
    .split(/\n[ \t]*\n+/)
    .map((block, index) => {
      const lines = block.split('\n')
      if (/^\d+$/.test(lines[0].trim())) lines.shift()
      const match = lines
        .shift()
        ?.trim()
        .match(/^(\d{1,2}:\d\d:\d\d[,.]\d{1,3})\s*-->\s*(\d{1,2}:\d\d:\d\d[,.]\d{1,3})/)
      const text = lines
        .join(' ')
        .trim()
        .replace(/<[^>]*>/g, '')
      if (!match || !text || text.length > 1000) throw Error('Invalid SRT cue ' + (index + 1))
      const start = toTime(match[1]),
        end = Math.min(duration, toTime(match[2]))
      if (start >= end) throw Error('Cue outside media at ' + (index + 1))
      return { id: index + 1, start, end, text }
    })
    .sort((a, b) => a.start - b.start)
  if (cues.length > 10000) throw Error('Too many captions')
  return cues
}
const overlap = (a, b) => a.start < b.end && b.start < a.end
const normal = (t) => t.toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, '')
export function retakes(cues, emit) {
  const cuts = []
  for (let i = 1; i < cues.length; i++) {
    const a = cues[i - 1],
      b = cues[i],
      key = normal(a.text)
    if (key.length >= 6 && key === normal(b.text) && b.start - a.end <= 4 && b.start - a.end >= 0.24) {
      cuts.push({
        type: 'retake',
        start: Math.max(0, a.start - 0.24, cues[i - 2]?.end ?? 0),
        end: Math.min(a.end + 0.24, b.start - 0.12),
        reason: '连续同句，保留后一遍 · ' + a.text,
        cue: a.id,
      })
      emit('story', 'retake', a.start, '发现重录 · ' + a.text)
    }
  }
  return cuts
}
const pacing = { gentle: [1.2, 0.26], balanced: [0.72, 0.16], tight: [0.46, 0.1] }
export function pauses(analysis, pace) {
  const [min, handle] = pacing[pace] || pacing.balanced
  const {
    audio: { quiet },
    cues,
    meta: { duration },
  } = analysis
  const cuts = []
  for (const q of quiet) {
    if (q.end - q.start < min || q.end - q.start >= duration * 0.94) continue
    let left = q.start
    const add = (end) => {
      if (end - left >= min - 0.001)
        cuts.push({
          start: left < 0.04 ? 0 : left + handle,
          end: duration - end < 0.04 ? duration : end - handle,
          type: 'pause',
          reason: '缩短 ' + round(end - left) + ' 秒停顿',
        })
    }
    for (const c of cues) {
      if (c.end <= left) continue
      if (c.start >= q.end) break
      add(c.start)
      left = Math.max(left, c.end)
    }
    add(q.end)
  }
  return cuts
}
export function selects({ thumbs, meta: { duration }, cues }, target) {
  if (cues.length) throw Error('Montage mode requires footage without speech captions')
  if (target >= duration) return []
  const count = Math.max(1, Math.min(Math.round(target / 2.8), thumbs.length, 60)),
    span = duration / count,
    len = target / count
  const cuts = []
  let pos = 0
  for (let i = 0; i < count; i++) {
    const group = thumbs.filter((t) => t.time >= i * span && t.time < (i + 1) * span)
    const score = (t) => t.contrast + Math.min(t.change, 30) * 0.5 - Math.abs(t.light - 125) * 0.15
    const best = group.sort((a, b) => score(b) - score(a))[0]
    const start = Math.min(
      (i + 1) * span - len,
      Math.max(i * span, (best?.time ?? (i + 0.5) * span) - len / 2)
    )
    if (start - pos > 0.1)
      cuts.push({ start: pos, end: start, type: 'montage', reason: '保留这一段中对比度和变化更明显的镜头' })
    pos = start + len
  }
  if (duration - pos > 0.1) cuts.push({ start: pos, end: duration, type: 'montage', reason: '收尾' })
  return cuts
}
export function plan(analysis, options = {}) {
  const { meta, cues } = analysis,
    { fps, duration } = meta,
    N = Math.round(duration * fps)
  const {
    pace = 'balanced',
    dedupe = false,
    restore = [],
    protect = [],
    cuts = [],
    mode = 'speech',
    target = 15,
  } = options
  const frame = (x) => Math.min(N, Math.max(0, Math.round(x * fps)))
  const protectedRanges = [...protect]
  for (const r of [...cuts, ...protect])
    if (
      !Number.isFinite(r.start) ||
      !Number.isFinite(r.end) ||
      r.start < 0 ||
      r.start >= r.end ||
      r.end > duration + 0.001
    )
      throw Error('Invalid source interval')
  const suggested =
    mode === 'montage'
      ? selects(analysis, target)
      : mode === 'manual'
        ? []
        : [...pauses(analysis, pace), ...analysis.retakes]
  const proposals = [
    ...suggested,
    ...cuts.map((r) => ({ ...r, type: 'custom', reason: r.reason || '指定删除' })),
  ]
    .map((r, index) => {
      const from = frame(r.start),
        to = frame(r.end)
      const id = r.type + '-' + from + '-' + to
      const conflict = protectedRanges.some((x) => overlap(x, { start: from / fps, end: to / fps }))
      const splits = cues.some((c) => overlap(c, r) && (r.start > c.start + 0.001 || r.end < c.end - 0.001))
      const blocked = conflict
        ? '保护区间'
        : splits
          ? '会截断字幕'
          : r.type === 'retake' && !dedupe
            ? '待确认重录'
            : restore.includes(id)
              ? '已恢复'
              : to <= from
                ? '不足一帧'
                : null
      return { ...r, id, from, to, blocked }
    })
    .sort((a, b) => a.from - b.from || a.to - b.to)
  const removed = []
  for (const { from, to, blocked } of proposals) {
    if (blocked) continue
    const prev = removed.at(-1)
    if (prev && from <= prev.to) prev.to = Math.max(to, prev.to)
    else removed.push({ from, to })
  }
  // Only absorb a flash between cuts when it has no cue, lock or restored decision.
  let spans = []
  let pos = 0,
    out = 0
  for (const { from, to } of [...removed, { from: N, to: N }]) {
    const window = { start: pos / fps, end: from / fps }
    const protectedGap = [...protectedRanges, ...cues, ...proposals.filter((p) => p.blocked)].some((x) =>
      overlap(window, x)
    )
    if (from > pos && (from - pos >= fps * 0.4 || protectedGap || !removed.length)) {
      const len = from - pos
      spans.push({
        from: pos,
        to: from,
        at: out,
        start: round(pos / fps),
        end: round(from / fps),
        output: round(out / fps),
        duration: round(len / fps),
      })
      out += len
    }
    pos = to
  }
  if (options.primary) {
    spans = primarySpans(options.primary, fps)
    if (!spans.length || spans.some((s) => s.to > N)) throw Error('主轨材料超出原片范围')
    out = spans.at(-1).at + spans.at(-1).to - spans.at(-1).from
    if (out > 14400 * fps) throw Error('Maximum length 4 hours')
    proposals.length = 0
    let cursor = 0
    for (const s of [...spans].sort((a, b) => a.from - b.from).concat({ from: N, to: N })) {
      if (cursor < s.from) {
        const r = { start: cursor / fps, end: s.from / fps }
        if (protectedRanges.some((p) => overlap(p, r))) throw Error('主轨剪切会丢失保护内容')
        proposals.push({
          ...r,
          id: 'trim-' + cursor + '-' + s.from,
          type: 'trim',
          from: cursor,
          to: s.from,
          reason: '主轨手动裁剪',
          blocked: null,
        })
      }
      cursor = Math.max(cursor, s.to)
    }
  }
  if (options.layers?.length) {
    const ids = new Set(spans.map((s, i) => s.id || 's' + i))
    if (options.layers.some((c) => ids.has(c.id))) throw Error('主轨和附加片段不能共用编号')
    checkLayers(options.layers, out)
  }
  if (out < Math.min(N, Math.ceil(0.4 * fps))) throw Error('Edit would remove the entire video')
  if (spans.length > 500) throw Error('Over 500 cuts. Use gentler pacing or a shorter excerpt.')
  const captions = captionsFor(analysis, spans, options)
  return {
    version: 1,
    rate: meta.rate,
    sourceDuration: duration,
    duration: round(out / fps),
    frames: out,
    spans,
    ...(options.layers?.length ? { layers: options.layers } : {}),
    captions,
    proposals,
  }
}
