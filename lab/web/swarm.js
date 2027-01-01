// Full replay only. Use the classic clock, but resolve every edit against this
// project's clips. The live view never samples background pointer paths.
export function assemblyPlan(p, rows, paths) {
  // A single finished render has one pickup and one landing. Don't hold
  // a short render in replay mode for the length of a full assembly.
  const duration = p.videoResult && p.clips.length === 1 ? 3700 : 15750
  const clicks = []
  for (const [area, , , keys] of paths) {
    if (area !== 'timeline') continue
    let last = 0
    for (const [end, , , , kind] of keys) {
      if (kind === 'c') clicks.push((last * duration) / 10000)
      last = end
    }
  }
  clicks.sort((a, b) => a - b)
  const events = new Map(rows.map((row) => [row.clip, row]))
  // finish.js mixes these storyboard triggers into score.wav. The bed log
  // records the mix once, while each trigger supplies its own frame and type.
  const bed = p.studio && p.clips.find((c) => c.track === 'score' && events.has(c.id))
  if (bed) {
    for (const cue of p.clips) {
      if (cue.track !== 'sfx' || !cue.metadata?.trigger || events.has(cue.id)) continue
      if (cue.at >= bed.at && cue.at < bed.at + bed.frames)
        events.set(cue.id, { actor: '音效', clip: cue.id, track: cue.track, at: cue.at, mix: bed.id })
    }
  }
  // One strictly increasing clock for every lane, including the music bed.
  // Preserve accents from the recorded clicks without splitting the film.
  const total = p.frames || Math.max(1, ...p.clips.map((c) => c.at + (c.frames || 1)))
  const timeAt = (frame) => {
    const t = Math.max(0, Math.min(1, frame / total))
    const slot = t * Math.max(0, clicks.length - 1)
    const index = Math.floor(slot)
    const start = clicks[index] || 0
    const tick = start + (slot - index) * ((clicks[index + 1] ?? start) - start)
    const span = clicks.at(-1) - clicks[0]
    const rhythm = span > 0 ? (tick - clicks[0]) / span : t
    return 1570 + (duration - 2410) * (0.74 * t + 0.26 * rhythm)
  }
  const assets = p.assets.map((a, i) => ({ id: a.id, delay: 465 + (i % 10) * 25 }))
  const clips = p.clips.map((c, i) => {
    const event = events.get(c.id),
      delay = timeAt(c.at)
    const source = c.track === 'v1' && p.assets.find((a) => a.id === c.asset)
    const range =
      source?.frames && c.from >= 0 && c.from + c.frames <= source.frames
        ? { asset: source.id, from: c.from / source.frames, to: (c.from + c.frames) / source.frames }
        : undefined
    const lift = delay - 610 - ((i * 73) % 215)
    return { id: c.id, clip: c, event, delay, lift, range, until: timeAt(c.at + (c.frames || 1)) }
  })
  const intervals = Math.max(1, clicks.length - 1)
  const clock = Array.from({ length: intervals + 1 }, (_, i) => ({
    offset: timeAt((total * i) / intervals) / duration,
    fraction: i / intervals,
  }))
  return { assets, clips, frames: total, end: duration, clock }
}
const replayTones = {
  sub: '#bc9aff',
  title: '#ffc075',
  v1: '#6bc1ff',
  sfx: '#ade88c',
  score: '#77e3b0',
  a2: '#6adfc3',
  a3: '#6adfc3',
  v2: '#ff95bc',
  v3: '#ff95bc',
}

// Each entry is one physical transfer, including the original source cut.
// Recording the origin and destination together prevents the cursor and
// its clip from drifting onto different clocks when the viewport changes.
export function swarmGestures(plan, rects) {
  const jobs = []
  const { stage, bin, cards, blocks } = rects
  if (bin)
    for (const { id, delay } of plan.assets) {
      const tile = cards.get(id)
      if (!tile || tile.floating) continue
      const block = tile.rect
      const y = block.y + block.height * 0.5
      jobs.push({
        key: 'asset/' + id,
        agent: '选材',
        role: 'import',
        track: 'assets',
        importing: true,
        block,
        tile,
        tone: '#ffca79',
        start: delay - 440,
        end: delay,
        a: [-165, y + (jobs.length % 2 ? -85 : 70)],
        b: [block.x, y],
        bend: jobs.length % 2 ? 0.08 : -0.07,
      })
    }
  for (const [i, { clip: c, event, delay, lift, range }] of plan.clips.entries()) {
    if (!event) continue
    let block = blocks.get(c.id)
    if (!block && event.mix) {
      const mix = blocks.get(event.mix),
        lane = rects.lanes?.get('score')
      if (mix && lane) {
        const x = lane.x + (lane.width * c.at) / plan.frames
        if (x >= mix.x && x < mix.x + mix.width) block = { ...mix, x, width: 2, tone: '#92e593' }
      }
    }
    if (!block) continue
    const tile = cards.get(event.pickup || c.asset)
    const b = [block.x, block.y + block.height / 2]
    let a = b
    if (tile) {
      const r = tile.rect
      a = [r.x + r.width * (range?.from ?? 0.45), r.y + r.height * (range?.from != null ? 0.78 : 0.55)]
    } else if (stage) {
      // Captions originate at the line on the monitor. Spread word pickups
      // across that line, not across unrelated thumbnails or the inspector.
      const anchor = (c.x ?? 0.5) + 0.06 * (((i * 3) % 7) - 3)
      a = [
        stage.x + stage.width * Math.max(0.08, Math.min(0.92, anchor)),
        stage.y + stage.height * (c.y ?? (c.track === 'sub' ? 0.845 : 0.55)),
      ]
    }
    jobs.push({
      key: c.id,
      agent: event.actor,
      role: event.role || event.actor,
      track: c.track,
      at: c.at,
      block,
      tile,
      range,
      text: c.text || c.name,
      a,
      b,
      start: lift ?? delay - 650,
      end: delay,
      tone: replayTones[c.track] || block.tone || '#bbabff',
      bend: (((i * 5) % 7) - 3) * 0.045 + (c.track === 'sub' ? 0.045 : -0.034),
    })
  }
  return jobs
}

// Give overlapping drags different hands of the same role. A free hand
// returns for its next pickup if there is time to get there naturally.
export function actionSampler(jobs, pathPoint, viewport = {}) {
  const width = viewport.width ?? Math.max(1, ...jobs.map((j) => j.b[0] + 60))
  const paths = []
  for (const job of [...jobs].sort((a, b) => a.start - b.start)) {
    const role = job.agent ?? job.track
    let chosen,
      shortest = Infinity
    for (const path of paths) {
      if (path.role !== role) continue
      const prev = path.tasks.at(-1),
        gap = job.start - prev.end
      if (gap < 85 || gap > 990) continue
      const distance = Math.hypot(job.a[0] - prev.b[0], job.a[1] - prev.b[1])
      if (gap < Math.min(510, 76 + distance * 0.43)) continue
      const cost = Math.abs(gap - 480) + distance * 0.14
      if (cost < shortest) {
        chosen = path
        shortest = cost
      }
    }
    if (!chosen) {
      chosen = { role, tasks: [], steps: [], id: paths.length }
      paths.push(chosen)
    }
    chosen.tasks.push(job)
  }
  for (const { id, tasks, steps } of paths) {
    const push = (start, end, a, b, job, kind, bend = 0) => {
      if (end > start) steps.push({ start, end, a, b, job, kind, bend })
    }
    const first = tasks[0],
      side = id % 2 ? 1 : -1
    if (!first.importing) {
      const origin = first.tile
        ? [-160, first.a[1] + side * (55 + (id % 4) * 48)]
        : viewport.height
          ? [first.a[0] * 0.77, -125]
          : [-165, first.a[1] - 91]
      const lead = Math.max(0, first.start - 470)
      push(lead, first.start - 52, origin, first.a, first, 'enter', side * 0.095)
      push(first.start - 52, first.start, first.a, first.a, first, 'hold')
    }
    for (const [i, job] of tasks.entries()) {
      push(job.start, job.end, job.a, job.b, job, 'work', job.bend)
      const next = tasks[i + 1]
      if (next) {
        const dwell = Math.min(70, (next.start - job.end) * 0.18)
        push(job.end, job.end + dwell, job.b, job.b, job, 'release')
        push(job.end + dwell, next.start - dwell, job.b, next.a, next, 'bridge', side * 0.12)
        push(next.start - dwell, next.start, next.a, next.a, next, 'hold')
      } else {
        const exit = job.importing ? [-170, job.b[1] + side * 54] : [width + 168, job.b[1] + side * 20]
        push(job.end, job.end + 65, job.b, job.b, job, 'release')
        push(job.end + 65, job.end + 520, job.b, exit, job, 'exit', side * 0.033)
      }
    }
  }
  return (ms) => {
    const hands = []
    for (const { steps, id } of paths) {
      if (!steps.length || ms <= steps[0].start || ms >= steps.at(-1).end) continue
      const { job, a, b, start, end, kind, bend } = steps.find((step) => step.end > ms)
      const t = (ms - start) / (end - start),
        working = kind === 'work'
      const [x, y] = pathPoint(a, b, t, bend, working)
      hands.push({
        id,
        job,
        x,
        y,
        tone: job.tone,
        kind,
        u: working ? t : undefined,
        pulse: working ? (ms - start) / 195 : 1,
      })
    }
    return hands
  }
}

// Route long diagonals around the lower left corner of the read-only pane.
// The correction is continuous and zero at both the pickup and the drop.
export function avoidInspector(point, panel) {
  if (!panel?.width || point.x > panel.right + 24 || point.y < panel.top - 4) return point
  const offset = Math.max(0, Math.min(point.x - panel.left + 24, panel.bottom + 4 - point.y))
  point.x -= offset
  point.y += offset
  return point
}

function layout() {
  const viewport = document.getElementById('scroll')
  const scroll = viewport.getBoundingClientRect()
  const ruler = document.querySelector('#grid .ruler .lane').getBoundingClientRect()
  const left = document.querySelector('#grid .laneName').getBoundingClientRect().right
  const right = Math.min(innerWidth, scroll.left + viewport.clientWidth)
  const bottom = Math.min(innerHeight, scroll.top + viewport.clientHeight)
  const blocks = new Map(),
    lanes = new Map()
  for (const lane of document.querySelectorAll('#grid .lane[data-id]')) {
    const b = lane.getBoundingClientRect()
    const top = Math.max(b.top, ruler.bottom)
    const height = Math.min(b.bottom, bottom) - top
    if (height < 12) continue
    lanes.set(lane.dataset.id, b)
    const tone = getComputedStyle(lane).getPropertyValue('--color').trim()
    for (const el of lane.querySelectorAll('.clip')) {
      const r = el.getBoundingClientRect()
      const x = Math.max(r.left, left),
        y = Math.max(r.top, top)
      const width = Math.min(r.right, right) - x,
        h = Math.min(r.bottom, bottom) - y
      if (width <= 0 || h <= 0) continue
      let shot
      const url = el.style.backgroundImage
      if (url.startsWith('url("')) {
        shot = new Image()
        shot.src = url.slice(5, -2)
      }
      blocks.set(el.dataset.id, { x, y, width, height: h, tone, shot })
    }
  }
  const cards = new Map()
  const assets = document.getElementById('assets')
  const bin = assets.getBoundingClientRect()
  // The closed bin has no thumbnail coordinates. Use its visible toggle as
  // the source of each real clip instead of sending the hands to (0,0).
  const toggle = !bin.width && document.getElementById('toggleLibrary')?.getBoundingClientRect()
  for (const card of assets.querySelectorAll('.asset')) {
    const cover = card.querySelector('.cover'),
      r = cover.getBoundingClientRect()
    const floating = !!toggle || r.y < bin.top - 2 || r.bottom > bin.bottom + 2
    const size = Math.min(90, r.width)
    // Offscreen sources are picked up from the lip of the bin, with the
    // correct thumbnail or waveform, never a neighbouring asset's cover.
    const rect =
      toggle ||
      (floating ? { x: r.x + (r.width - size) / 2, y: bin.bottom - 31, width: size, height: 40 } : r)
    cards.set(card.dataset.assetId, { rect, floating, image: cover.querySelector('img,canvas') })
  }
  return {
    bin,
    stage: document.getElementById('stage').getBoundingClientRect(),
    exclusion: document.querySelector('.inspector').getBoundingClientRect(),
    cards,
    blocks,
    lanes,
  }
}

export function swarmReplay(plan, { pathPoint, paintMark, markPath }) {
  const canvas = document.createElement('canvas')
  canvas.className = 'crewSwarm'
  canvas.setAttribute('aria-hidden', 'true')
  const ctx = canvas.getContext('2d')
  const shape = new Path2D(markPath)
  document.body.append(canvas)
  let lastTips = new Map()
  let sample,
    rects,
    width,
    height,
    scale,
    dirty = true
  const invalidate = () => {
    dirty = true
  }
  window.addEventListener('scroll', invalidate, true)
  window.addEventListener('resize', invalidate)
  const observer = new ResizeObserver(invalidate)
  for (const el of document.querySelectorAll('#scroll, #assets, .inspector')) observer.observe(el)
  function resize() {
    lastTips.clear()
    dirty = false
    width = innerWidth
    height = innerHeight
    const ratio = Math.min(2, devicePixelRatio || 1)
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    rects = layout()
    scale = Math.max(0.76, Math.min(1.12, width / 1310))
    const jobs = swarmGestures(plan, rects)
    sample = actionSampler(jobs, pathPoint, { width, height })
    canvas.dataset.targets = String(jobs.length)
  }
  function outline(b, tone) {
    ctx.strokeStyle = tone
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.roundRect(b.x + 1, b.y + 1, b.width - 2, b.height - 2, 4)
    ctx.stroke()
  }
  function feedback(h) {
    const { job, x, y, tone, u } = h
    const { tile, block: target } = job
    if (h.kind === 'release') {
      outline(target, tone)
      return
    }
    if (u == null) return
    ctx.save()
    if (tile && !job.importing && !tile.floating && u < 0.35) {
      outline(tile.rect, tone)
      if (job.range) {
        const { x, y, width, height } = tile.rect
        ctx.fillStyle = tone
        ctx.fillRect(
          x + job.range.from * width,
          y + height - 6,
          Math.max(2, width * (job.range.to - job.range.from)),
          4
        )
      }
    }
    if (u > 0.74) outline(target, tone)
    const image = target.shot?.naturalWidth ? target.shot : tile?.image
    const isWave = image?.tagName === 'CANVAS'
    const hasImage = isWave || image?.naturalWidth
    const f = Math.max(0, Math.min(1, (u - 0.66) / 0.34))
    const drop = f * f * (3 - 2 * f)
    const w = job.importing
      ? target.width
      : (hasImage ? 91 : 106) * scale * (1 - drop) + target.width * drop
    const height = job.importing
      ? target.height
      : (hasImage ? 53 : 29) * scale * (1 - drop) + target.height * drop
    // Keep the grabbed corner attached to the tip until the real block
    // occupies exactly this rectangle. No opacity or reveal masks.
    const left = x - (job.importing ? 0 : 9 * (1 - drop))
    const top = y - height * 0.5 - (job.importing ? 0 : height * 0.46 * (1 - drop))
    ctx.beginPath()
    ctx.roundRect(left, top, w, height, 5)
    ctx.shadowColor = '#03030a80'
    ctx.shadowBlur = 10
    ctx.shadowOffsetY = 3
    ctx.fillStyle = '#17181d'
    ctx.fill()
    ctx.shadowColor = 'transparent'
    ctx.save()
    ctx.clip()
    if (hasImage) {
      const fit = isWave ? w : Math.min(w, (height * image.naturalWidth) / image.naturalHeight)
      ctx.drawImage(image, left + (w - fit) / 2, top, fit, height)
      if (isWave && w > 49 && !job.importing) {
        ctx.fillStyle = tone
        ctx.textBaseline = 'top'
        ctx.font = '600 10px -apple-system, sans-serif'
        ctx.fillText((job.text || '').slice(0, 8), left + 5, top + 5)
      }
    } else {
      ctx.fillStyle = tone + '40'
      ctx.fillRect(left, top, w, height)
      ctx.font = '550 ' + Math.max(10, Math.round(12 * scale)) + 'px -apple-system, sans-serif'
      ctx.textBaseline = 'middle'
      ctx.fillStyle = '#fffcff'
      const text = job.text || job.agent
      ctx.fillText(text.length > 7 ? text.slice(0, 6) + '…' : text, left + 7, top + height / 2)
    }
    ctx.restore()
    ctx.strokeStyle = tone
    ctx.lineWidth = 1.5
    ctx.stroke()
    if (h.pulse < 1 && !job.importing) {
      ctx.beginPath()
      ctx.arc(...job.a, 3 + 11 * h.pulse, 0, 2 * Math.PI)
      ctx.stroke()
    }
    ctx.restore()
  }
  function draw(ms) {
    if (dirty) resize()
    const hands = sample(ms)
    const actions = hands.map((h) => h.job.key).join('、')
    if (canvas.dataset.actions !== actions || canvas.dataset.cursors !== String(hands.length)) {
      canvas.dataset.cursors = String(hands.length)
      canvas.dataset.agents = [...new Set(hands.map((h) => h.job.agent))].join('、')
      canvas.dataset.actions = actions
    }
    for (const hand of hands) avoidInspector(hand, rects.exclusion)
    ctx.clearRect(0, 0, width, height)
    const occupied = hands.map((h) => [h.x - 2, h.y - 2, 16 * scale, 18 * scale])
    // A short taper follows the measured movement of each working tip.
    // Discard it across cuts, scrolling and inactive gaps.
    const tips = new Map()
    for (const h of hands) {
      const trail = (lastTips.get(h.id) || []).filter((t) => ms - t.ms <= 96)
      const old = trail[0]
      trail.push({ x: h.x, y: h.y, ms })
      tips.set(h.id, trail)
      if (!old || Math.hypot(h.x - old.x, h.y - old.y) < 5) continue
      ctx.save()
      const streak = ctx.createLinearGradient(old.x, old.y, h.x, h.y)
      streak.addColorStop(0, 'transparent')
      streak.addColorStop(1, h.tone)
      ctx.globalAlpha = 0.55
      ctx.strokeStyle = streak
      ctx.lineWidth = 3 * scale
      ctx.beginPath()
      ctx.moveTo(old.x, old.y)
      for (const t of trail) ctx.lineTo(t.x, t.y)
      ctx.stroke()
      ctx.restore()
    }
    lastTips = tips
    for (const h of hands) feedback(h)
    const size = Math.max(10, Math.round(scale * 11))
    ctx.font = '650 ' + size + 'px -apple-system, BlinkMacSystemFont, sans-serif'
    ctx.textBaseline = 'middle'
    for (const h of hands) {
      const { x, y, tone, job } = h
      ctx.globalAlpha = 1
      const press = h.u == null ? 0 : Math.max(0, 1 - h.u * 4)
      paintMark(ctx, shape, x, y, scale * (1 - 0.13 * press), tone, true)
      const label = job.agent
      const w = Math.ceil(ctx.measureText(label).width) + 12,
        l = size + 6
      let pos,
        cost = Infinity
      for (const [dx, dy] of [
        ...(h.u != null
          ? [
              [12, 16],
              [-w - 4, 12],
            ]
          : [
              [-w - 5, 8],
              [16, 12],
            ]),
        [10, -l - 3],
        [-w - 4, -l - 4],
        [15, 27],
        [-w, -l - 18],
      ]) {
        const a =
            job.importing || h.kind === 'exit' || h.kind === 'enter'
              ? x + dx
              : Math.min(width - w - 2, Math.max(2, x + dx)),
          b =
            h.kind === 'enter' || h.kind === 'exit' ? y + dy : Math.min(height - l - 2, Math.max(2, y + dy))
        const panel = rects.exclusion
        if (a + w > panel.left && a < panel.right && b < panel.bottom && b + l > panel.top) continue
        let overlap = 0
        for (const [ox, oy, ow, oh] of occupied)
          overlap +=
            Math.max(0, Math.min(a + w, ox + ow) - Math.max(a, ox)) *
            Math.max(0, Math.min(b + l, oy + oh) - Math.max(b, oy))
        if (overlap < cost) {
          cost = overlap
          pos = [a, b, w, l]
        }
        if (!cost) break
      }
      if (!pos) continue
      occupied.push(pos)
      ctx.fillStyle = tone
      ctx.beginPath()
      ctx.roundRect(...pos, 5)
      ctx.fill()
      ctx.fillStyle = '#16171b'
      const baseline = pos[1] + l / 2 + 0.5
      ctx.fillText(job.agent, pos[0] + 6, baseline)
    }
    ctx.globalAlpha = 1
  }
  return {
    draw,
    invalidate,
    remove() {
      window.removeEventListener('scroll', invalidate, true)
      window.removeEventListener('resize', invalidate)
      observer.disconnect()
      canvas.remove()
    },
  }
}
