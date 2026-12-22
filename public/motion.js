// Screen Swarm's movement/hold/click notation is retained between edits.
// Each drag replaces part of one path, including its approach and release.
// Everything is sampled by time, never by advancing mutable animation state.
const clamp = (n, a = 0, b = 1) => Math.max(a, Math.min(b, n))
const smooth = (p) => p * p * (3 - 2 * p)
const cubic = (p) => (p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2)
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1])
const palette = [
  '#ff947e',
  '#6ed0ff',
  '#ef98c9',
  '#a997ff',
  '#ffd06a',
  '#6adfc3',
  '#9cb8ff',
  '#ffaf67',
  '#d899ff',
  '#ff7897',
  '#83e3f5',
  '#cadf83',
]
export function pathPoint(a, b, u, bend, drag = false) {
  const e = drag ? smooth(u) : cubic(u)
  const dx = b[0] - a[0],
    dy = b[1] - a[1]
  // Horizontal/vertical handles must stay on their rails.
  const arc = Math.sin(Math.PI * (drag ? e : u)) * bend
  return [a[0] + dx * e - dy * arc, a[1] + dy * e + dx * arc]
}

function firstEndingAfter(segments, t) {
  let lo = 0,
    hi = segments.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (segments[mid].end <= t) lo = mid + 1
    else hi = mid
  }
  return lo
}

// Anchor the reference coordinates to the visible panels. An absent panel
// falls back to the ruler, never to the movie or a hidden control.
function anchors(rects, area, id) {
  const { ruler, shots, audio } = rects
  const tracks =
    rects.lanes ?? [ruler, rects.samples, rects.marks, shots, shots, audio].filter((r) => r?.height > 0)
  const cards = [
    ...new Set([
      ...(rects.floatingMain ? [] : rects.bank),
      ...Object.values(rects.assets || {})
        .filter((a) => !a.floating)
        .map((a) => a.rect),
    ]),
  ].filter((r) => r?.height > 0 && r.y < ruler.y)
  return (x, y) => {
    if (area === 'timeline') {
      const row = tracks[clamp(Math.floor(y * tracks.length), 0, tracks.length - 1)]
      return [row.x + row.width * x, row.y + row.height * (0.23 + (0.53 * ((id * 11) % 7)) / 6)]
    }
    if ((area === 'media' || (area === 'controls' && !rects.controls)) && cards.length) {
      const card =
        cards[
          Math.min(
            cards.length - 1,
            (Math.floor((area === 'media' ? x : 1 - y) * cards.length) + (id % 2)) % cards.length
          )
        ]
      return [
        card.x + card.width * (0.18 + 0.64 * x),
        card.y + card.height * (0.13 + 0.46 * y + (id % 2) * 0.22),
      ]
    }
    const box = rects[area]?.height ? rects[area] : ruler
    return [box.x + x * box.width, box.y + y * box.height]
  }
}

function baseline(source, rects, viewport, id) {
  const [area, , initial, keys] = source
  const map = anchors(rects, area, id)
  const convert = (x, y) => map(clamp(x / 1000, 0.01, 0.99), clamp(y / 1000, 0.01, 0.99))
  let a = convert(...initial),
    start = 0
  const spans = []
  for (const [at, x, y, bend, type] of keys) {
    const b = type === 'm' ? convert(x, y) : a
    // A few source samples are coincident and far apart. Keep the dwell,
    // and borrow time from the following idle interval for fast travel.
    const minimum = type === 'm' ? Math.min(0.045, (distance(a, b) / viewport.width) * 0.041) : 0.0004
    const end = Math.max(at / 10000, start + Math.max(0.0004, minimum))
    spans.push({ start, end, a, b, bend: bend / 1000, type })
    start = end
    a = b
  }
  return (t) => {
    const s = spans[Math.min(spans.length - 1, firstEndingAfter(spans, t))]
    const u = clamp((t - s.start) / (s.end - s.start))
    return { point: pathPoint(s.a, s.b, u, s.bend), kind: s.type, u }
  }
}

function hold(point) {
  return { point, kind: 'h', u: 0 }
}
function travel(a, b, t, start, end, bend) {
  if (t <= start) return hold(a)
  if (t >= end) return hold(b)
  const u = (t - start) / (end - start)
  return { point: pathPoint(a, b, u, bend), kind: 'm', u }
}

function trace(worker, t) {
  const { jobs, rest, bend } = worker
  const n = firstEndingAfter(jobs, t)
  const next = jobs[n],
    prev = jobs[n - 1]
  if (next && t >= next.start) {
    const u = clamp((t - next.start) / (next.end - next.start))
    return { point: pathPoint(next.a, next.b, u, next.bend, true), kind: 'drag', u, job: next }
  }
  if (!prev && !next) return rest(t)
  // Short moves between two handles are direct. Long gaps rejoin the
  // original worker path, with the join position sampled at a fixed time.
  const left = prev?.end ?? 0,
    right = next?.start ?? 1
  const gap = right - left
  if (gap < 0.09) {
    if (!next) return hold(prev.b)
    const a = prev?.b || rest(left).point,
      b = next.a
    const settle = Math.min(0.006, gap * 0.16)
    const length = Math.min(0.044, gap - 2 * settle)
    const start = right - settle - length
    return travel(a, b, t, start, start + length, bend)
  }
  if (prev && t < left + 0.045)
    return travel(prev.b, rest(left + 0.045).point, t, left + 0.006, left + 0.045, bend)
  if (next && t >= right - 0.045)
    return travel(rest(right - 0.045).point, next.a, t, right - 0.045, right - 0.006, -bend)
  return rest(t)
}

// Reserve one physical hand per simultaneous gesture. Large edits keep
// every clip on screen even when there are more handles than pointers.
export function choreography(motion, rects, viewport, gestures, seconds = 15.75) {
  const { width, height } = viewport
  const limit = rects.limit ?? (width < 610 ? 10 : width < 860 ? 16 : width < 1100 ? 22 : 28)
  const crew = motion
    .map((data, id) => ({
      id,
      area: data[0],
      size: data[1],
      tone: palette[id % palette.length],
      jobs: [],
      bend: (id % 2 === 0 ? 1 : -1) * (0.018 + (id % 4) * 0.007),
      rest: baseline(data, rects, viewport, id),
    }))
    .filter(
      (w) => Math.floor(((w.id + 1) * limit) / motion.length) !== Math.floor((w.id * limit) / motion.length)
    )
  function reserve(job) {
    let best,
      lowest = Infinity
    for (const w of crew) {
      const n = firstEndingAfter(w.jobs, job.start),
        prev = w.jobs[n - 1],
        next = w.jobs[n]
      const left = job.start - (prev?.end ?? 0),
        right = (next?.start ?? 1) - job.end
      if (left < 0.005 || right < 0.005) continue
      const d =
        distance(prev && left < 0.09 ? prev.b : w.rest(Math.max(0, job.start - 0.045)).point, job.a) / width
      const after = next && right < 0.09 ? distance(job.b, next.a) / width : 0
      if (left < d * 0.038 + 0.006 || right < after * 0.038 + 0.006) continue
      const affinity = w.area === job.area ? 0 : w.area === 'timeline' ? 0.15 : 0.46
      const linked =
        (prev?.key === job.key && prev?.task === '字幕' && job.task === '对齐') ||
        (next?.key === job.key && next?.task === '切分' && job.task === '定位') ||
        (next?.key === job.key && next?.task === '移除' && job.task === '选区')
      const score = d + after + affinity + w.jobs.length * 0.023 - (linked ? 1 : 0)
      if (score < lowest) {
        best = { w, n }
        lowest = score
      }
    }
    if (!best) return false
    best.w.jobs.splice(best.n, 0, job)
    return true
  }
  const flexible = new Set(['对齐', '动效', '近景', '检查', '预览', '淡入', '淡出'])
  for (const job of [...gestures].sort((a, b) => a.priority - b.priority || a.start - b.start)) {
    job.assigned = reserve(job)
    if (job.assigned) continue
    // Find an open hand for a secondary pass. Listen before the waste has
    // lifted, adjust an effect after placement. Only the display time moves.
    const step = job.task === '听检' ? -0.005 : flexible.has(job.task) ? 0.005 : 0
    if (!step) continue
    const { start, end } = job
    for (let i = 1; !job.assigned && i <= 20; i++) {
      const shift = i * step
      if (end + shift > 0.987 || start + shift < 0.01) break
      job.start = start + shift
      job.end = end + shift
      job.assigned = reserve(job)
    }
    if (!job.assigned) Object.assign(job, { start, end })
  }
  const frames = Math.max(60, seconds * 60)
  function screen(w, t) {
    const s = trace(w, clamp(t))
    s.x = clamp(s.point[0], 6, width - 6)
    s.y = clamp(s.point[1], 5, height - 18)
    return s
  }
  return function at(t) {
    return crew.map((w) => {
      const { x, y, kind, u, job } = screen(w, t)
      const trail = []
      if (kind === 'm') {
        const p = screen(w, t - 2 / frames)
        if (Math.hypot(x - p.x, y - p.y) > Math.max(11, width / 85))
          trail.push(p, screen(w, t - 4 / frames))
      }
      const press = kind === 'drag' || (kind === 'c' && u < 0.2)
      const pulse = job ? ((t - job.start) * frames) / 6 : kind === 'c' ? u / 0.38 : 1
      return {
        id: w.id,
        x,
        y,
        u,
        job,
        kind,
        tone: w.tone,
        size: w.size,
        pressed: press,
        pulse,
        trail,
        alpha: clamp((t * frames + 4) / 8, 0.15, 1),
      }
    })
  }
}
