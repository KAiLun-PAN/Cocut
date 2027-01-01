import { storyboard } from '../public/storyboard.js'
import { captionsFor } from '../public/changes.js'
import { primarySpans, checkLayers } from '../public/multitrack.js'
import { trackOrder } from './track-order.js'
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
const pacing = { spoken: [0.43, 0.11], gentle: [1.2, 0.26], balanced: [0.72, 0.16], tight: [0.46, 0.1] }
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
      let pad = handle
      if (pace === 'spoken' && end - left >= min - 0.001) {
        const previous = cues.findLast((c) => c.end <= left + 0.05)
        const next = cues.find((c) => c.start >= end - 0.05)
        const section =
          /^(?:第[一二三四五六七八九十0-9]|所以|总之|最后|接下来|还有一点|first|second|finally)/iu.test(
            next?.text || ''
          )
        const emphasis = /[。？！?!]$|凭什么|为什么|怎么|值得|到底/u.test(previous?.text || '')
        const short =
          (previous && previous.end - previous.start < 0.52) || (next && next.end - next.start < 0.52)
        pad = section ? 0.219 : emphasis ? 0.19 : short ? 0.165 : 0.128
        if (end - left < 2 * pad + 0.142) return
      }
      if (end - left >= min - 0.001)
        cuts.push({
          start: left < 0.04 ? 0 : left + pad,
          end: duration - end < 0.04 ? duration : end - pad,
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
  if (options.trim && mode === 'speech' && cues.length) {
    const head = Math.max(0, cues[0].start - 0.32),
      tail = Math.min(duration, cues.at(-1).end + 0.42)
    const handles = []
    if (head > 0.24) handles.push({ type: 'edge', start: 0, end: head, reason: '片头保留起音前 0.32 秒' })
    if (duration - tail > 0.24)
      handles.push({ type: 'edge', start: tail, end: duration, reason: '片尾保留尾字后 0.42 秒' })
    for (let i = suggested.length - 1; i >= 0; i--) {
      const r = suggested[i]
      if (r.type === 'pause' && handles.some((h) => overlap(r, h))) suggested.splice(i, 1)
    }
    suggested.push(...handles)
  }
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
    if (
      analysis.reel &&
      spans.some((s) => !analysis.reel.shots.some((t) => s.from >= t.pos && s.to <= t.pos + t.count))
    )
      throw Error('集锦片段不能跨越两条原视频的边界')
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
  const edit = {
    version: 1,
    rate: meta.rate,
    sourceDuration: duration,
    duration: round(out / fps),
    frames: out,
    spans,
    ...(options.layers?.length ? { layers: options.layers } : {}),
    ...(options.trackOrder !== undefined ? { trackOrder: trackOrder(options.trackOrder) } : {}),
    captions,
    proposals,
    ...(options.liteScene !== undefined ? { liteScene: options.liteScene } : {}),
  }
  if (analysis.reel) {
    edit.ambience = spans.map((s, i) => {
      const shot = analysis.reel.shots.find((t) => s.from >= t.pos && s.from < t.pos + t.count)
      if (!shot || !i || s.from === spans[i - 1].to) return 0
      const before = spans[i - 1].to - spans[i - 1].from
      return Math.min(Math.round(fps * 0.46), Math.floor(before * 0.38), s.from - shot.pos)
    })
  }
  // Timing and position on the subtitle lane must not move title cards,
  // camera cuts or sound cues. Plain SRT cannot express custom positions.
  const original = options.subtitleEdits
    ? { ...edit, captions: captionsFor(analysis, spans, { ...options, subtitleEdits: undefined }) }
    : edit
  const positioned = captions.some((c) => c.x != null || c.y != null)
  const style = options.style ?? (options.art?.length ? 'studio' : 'plain')
  const show = storyboard(
    original,
    positioned && style === 'plain' ? { ...options, style: 'captions' } : options,
    meta
  )
  if (show) edit.storyboard = show
  if (options.musicGain != null && show && show.music !== 'off' && !show.sounds.length)
    edit.musicGain = options.musicGain
  return edit
}
