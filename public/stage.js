import { waveBars } from './multitrack.js'
// The same action tape drives a Canvas inspector and the command-line demo.
// Pointer paths borrow Screen Swarm's stroke rhythm. All destinations, carries,
// blade passes, removed strips and snapped positions come from the current edit.
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v))
const lerp = (a, b, t) => a + (b - a) * t
const ramp = (t, a, b) => clamp((t - a) / (b - a))
const smooth = (u) => u * u * (3 - 2 * u)
const ease = (t, a, b) => smooth(ramp(t, a, b))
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
const middle = (r) => [r.x + r.width / 2, r.y + r.height / 2]
const rank = (i, n) => (n <= 1 ? 0.4 : i / (n - 1))
const font = '-apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'
export function phaseAt(t) {
  return t < 0.19
    ? '选取素材'
    : t < 0.34
      ? '定位剪点'
      : t < 0.5
        ? '拆分音画'
        : t < 0.62
          ? '移除废段'
          : t < 0.75
            ? '磁吸合并'
            : t < 0.91
              ? '对齐声画与字幕'
              : '逐段核验'
}
export function stage({ ctx: c, tape, analysis, edit, motion, images, click = () => {} }) {
  const { frames: N, output: M, parts, reels, splits, captions } = tape
  const { wave } = analysis.audio
  const commands = new Map(tape.actions.map((a) => [a.id, a]))
  const cards = tape.actions.filter((a) => a.op === 'graphic')
  const closeups = tape.actions.filter((a) => a.op === 'reframe')
  const moves = motion.map(([area, size, start, keyframes]) => ({
    size,
    keyframes: keyframes.filter((k) => k[4] === 'm'),
  }))
  const workers = moves.map((m, i) => ({ ...m, id: i, tone: palette[i % palette.length] }))
  const keeps = parts.filter((p) => !p.remove),
    waste = parts.filter((p) => p.remove)
  const grabs = new Set()
  const active = new Map()
  let now, scale, width, height, used, labels
  function box(x, y, w, h, color, r = 3, stroke) {
    if (w <= 0 || h <= 0) return
    c.beginPath()
    c.roundRect(x, y, w, h, Math.min(r, w * 0.5, h * 0.5))
    if (color) {
      c.fillStyle = color
      c.fill()
    }
    if (stroke) {
      c.lineWidth = 1
      c.strokeStyle = stroke
      c.stroke()
    }
  }
  function text(s, x, y, color = '#e9efff', px = 11, max = Infinity, weight = 500) {
    if (max < 6) return
    c.fillStyle = color
    c.font = weight + ' ' + px + 'px ' + font
    c.textBaseline = 'middle'
    c.textAlign = 'left'
    if (max < Infinity && String(s).length * px > max) {
      c.save()
      c.beginPath()
      c.rect(x - 1, y - px, max, px * 2)
      c.clip()
      c.fillText(s, x, y)
      c.restore()
    } else c.fillText(s, x, y)
  }
  function line(x, y, x1, y1, color, stroke = 1) {
    c.beginPath()
    c.moveTo(x, y)
    c.lineTo(x1, y1)
    c.lineWidth = stroke
    c.strokeStyle = color
    c.stroke()
  }
  function snap(id, at, tone) {
    if (now < at) {
      grabs.delete(id)
      return
    }
    if (!grabs.has(id)) {
      grabs.add(id)
      if (now - at < 0.012) click(tone)
    }
  }
  function placeLabel(x, y, w, h) {
    let cost = Infinity,
      best
    for (const [i, [ox, oy]] of [
      [11, 14],
      [-w - 4, 16],
      [13, -h - 3],
      [-w - 5, -h - 3],
      [13, 27],
      [-w, -h - 16],
    ].entries()) {
      const a = clamp(x + ox, 2, width - w - 3),
        b = clamp(y + oy, 2, height - h - 3)
      let score = 3 * i
      for (const [l, t, r, d] of used)
        score +=
          Math.max(0, Math.min(a + w + 2, r) - Math.max(a - 2, l)) *
          Math.max(0, Math.min(b + h, d) - Math.max(b, t))
      if (score < cost) {
        cost = score
        best = [a, b, a + w, b + h]
      }
      if (!score) break
    }
    used.push(best)
    return best
  }
  function stroke(id, task, start, end, a, b, key = 0, slot) {
    const worker = workers[id % workers.length]
    const { size, tone, keyframes } = worker
    if (now < start - 0.035 || now > end + 0.024) return
    const k = keyframes[(key + id) % keyframes.length]
    const u = ramp(now, start, end)
    const e = smooth(u),
      arc = (k[3] * 0.002 + 0.046 * (id % 2 === 0 ? 1 : -1)) * Math.sin(u * Math.PI)
    const dx = b[0] - a[0],
      dy = b[1] - a[1]
    let x = a[0] + dx * e - dy * arc,
      y = a[1] + dy * e + dx * arc
    const approach = ease(now, start - 0.035, start),
      release = ease(now, end, end + 0.024)
    x += (k[1] / 1000 - 0.5) * 115 * (1 - approach) + release * (19 - (id % 6) * 8)
    y += (k[2] / 1000 - 0.5) * 90 * (1 - approach) - release * 26
    const pressed = u > 0 && u < 1
    const p = {
      id: worker.id,
      x,
      y,
      u,
      task,
      alpha: Math.min(approach * 2, (1 - release) * 1.7, 1),
      size,
      tone,
      pressed,
      pulse: Math.min(Math.abs(now - end), Math.abs(now - start)) / 0.017,
      dx,
      dy,
    }
    const index = slot ?? worker.id
    const previous = active.get(index)
    if (!previous || previous.alpha < p.alpha || !previous.pressed) active.set(index, p)
    snap(task + key + ':' + id, end, 600 + (worker.id % 8) * 103)
    return p
  }
  function pointer({ id, x, y, task, alpha, size, tone, pressed, pulse, u, dx, dy }) {
    if (alpha <= 0) return
    const f = scale * size * (pressed ? 0.91 : 1)
    c.save()
    c.globalAlpha *= alpha
    if (pulse < 1) {
      c.save()
      c.globalAlpha *= 1 - pulse
      c.strokeStyle = tone
      c.lineWidth = 1.6
      c.beginPath()
      c.arc(x, y, 3 + 14 * pulse, 0, Math.PI * 2)
      c.stroke()
      c.restore()
    }
    c.save()
    c.translate(x, y)
    c.scale(f, f)
    c.fillStyle = tone
    c.lineJoin = 'round'
    c.lineWidth = 1.5
    c.strokeStyle = '#fff'
    c.beginPath()
    c.moveTo(0, 0)
    c.lineTo(2.6, 20)
    c.lineTo(7.4, 14.8)
    c.lineTo(12, 23.4)
    c.lineTo(15.9, 21)
    c.lineTo(11.4, 13)
    c.lineTo(19.8, 11.4)
    c.closePath()
    if (pressed && Math.hypot(dx, dy) > 60) {
      c.save()
      c.globalAlpha *= 0.2
      c.translate(-dx * 0.011 * Math.sin(Math.PI * u), -dy * 0.011 * Math.sin(Math.PI * u))
      c.fill()
      c.restore()
    }
    c.shadowColor = '#0009'
    c.shadowBlur = 3
    c.fill()
    c.stroke()
    c.restore()
    if (labels) {
      const fontPx = clamp(scale * 11.5, 10, 13),
        label = task + ' ' + String(id + 1).padStart(2, '0')
      const w = fontPx * 3.83 + 12,
        h = fontPx + 5
      const [a, b] = placeLabel(x, y, w, h)
      box(a, b, w, h, tone, 4, '#ffffffe0')
      text(label, a + 6, b + h / 2 + 0.6, '#121720', fontPx, w - 6, 680)
    }
    c.restore()
  }
  function film(x, y, w, h, from, to, tone = '#668caa') {
    if (w < 0.8) return
    box(x, y, w, h, '#1d303e', 3, tone)
    if (w < 3) return
    c.save()
    c.beginPath()
    c.roundRect(x + 1, y + 1, w - 2, h - 2, 2)
    c.clip()
    const cells = clamp(Math.round(w / (h * 1.54)), 1, 42),
      cw = w / cells
    for (let i = 0; i < cells; i++) {
      const frame = lerp(from, to, (i + 0.5) / cells)
      const pic = images[clamp(Math.floor((frame / N) * images.length), 0, images.length - 1)]
      if (!pic?.width) continue
      const zoom = Math.max(cw / pic.width, h / pic.height),
        sw = cw / zoom,
        sh = h / zoom
      c.drawImage(pic, (pic.width - sw) / 2, (pic.height - sh) / 2, sw, sh, x + i * cw, y, cw + 0.55, h)
    }
    c.restore()
  }
  function audio(x, y, w, h, from, to, selected = false) {
    if (!wave.length || w < 1) return
    box(x, y, w, h, selected ? '#19535d' : '#183d46', 3, selected ? '#7ce5ef' : null)
    c.fillStyle = selected ? '#88e4f5' : '#56baca'
    for (let j = 2; j < w - 1; j += 2.6) {
      const v = wave[Math.min(wave.length - 1, Math.floor((lerp(from, to, j / w) / N) * wave.length))] || 0
      const dh = Math.max(1, v * 0.009 * h)
      c.fillRect(x + j, y + (h - dh) / 2, 1.65, dh)
    }
  }
  return function render(t, rects, viewport) {
    now = clamp(t)
    used = []
    active.clear()
    width = viewport.width
    height = viewport.height
    scale = clamp(width / 1550, 0.72, 1.15)
    labels = width > 720
    const { shots: v, audio: a, subs: s, marks: m, samples: h, bank, crew, ruler: r } = rects
    const W = v.width,
      L = v.x,
      source = (x) => L + (W * x) / N,
      dest = (x) => L + (W * x) / M
    const moving = ease(t, 0.549, 0.722)
    const xmap = (x, y) => lerp(source(x), dest(y), moving)
    const fps = analysis.meta.fps
    const projectedFrame = (f) => keeps.find((k) => k.from <= f && f < k.to)
    const origin = (i, collection) => middle(collection[i % collection.length] || v)
    const visualCenter = (p) => [clamp(p.x, L, L + W), clamp(p.y, 15, height - 16)]
    const bankFor = (frame) => bank[Math.min(bank.length - 1, Math.floor((frame / N) * bank.length))] || m
    const outlined = (cell, color) => box(cell.x, cell.y, cell.width, cell.height, color + '15', 4, color)
    const rulers = Math.max(3, Math.min(Math.floor(W / 84), Math.ceil(lerp(N, M, moving) / fps)))
    for (let i = 0; i < rulers; i++) {
      const n = (lerp(N, M, moving) * i) / rulers / fps,
        left = L + (W * i) / rulers
      text(
        String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(Math.floor(n % 60)).padStart(2, '0'),
        left,
        r.y + 10,
        '#a8afbe',
        10
      )
      for (let k = 0; k < 6; k++)
        line(
          left + (W * k) / rulers / 6,
          r.y + r.height - (k ? 3 : 6),
          left + (W * k) / rulers / 6,
          r.y + r.height,
          '#555966'
        )
    }
    // Link the source thumbnails to a real strip of pictures and a waveform.
    for (const [i, reel] of reels.entries()) {
      const { from, to } = reel
      const thumb = bankFor((from + to) / 2),
        x = source(from),
        w = ((to - from) / N) * W
      const delay = rank(i, reels.length) * 0.11
      const start = 0.017 + delay + (i % 3) * 0.005,
        end = start + 0.079 + (i % 4) * 0.004
      const hand = stroke(i, '取景', start, end, middle(thumb), [x + w * 0.53, v.y + v.height * 0.52], i)
      if (hand) {
        if (hand.u < 0.3) outlined(thumb, hand.tone)
        if (hand.pressed) {
          const u = smooth(hand.u),
            cw = lerp(Math.min(132, thumb.width), w, u),
            ch = lerp(thumb.height, v.height, u)
          const x0 = hand.x - cw * 0.53,
            y0 = hand.y - ch * 0.52
          c.save()
          c.globalAlpha = 0.88
          c.shadowColor = '#0009'
          c.shadowBlur = 12
          film(x0, y0, cw, ch, from, to, hand.tone)
          c.restore()
          line(x, v.y - 4, x, v.y + v.height + 4, hand.tone, 1.3)
          box(x, v.y, w, v.height, hand.tone + '2b', 3, hand.tone)
        }
      }
      if (t >= end && t < 0.26) film(x, v.y, w + 0.5, v.height, from, to)
      const f = ease(t, start + 0.012, end + 0.01)
      if (wave.length && t < 0.26 && f > 0) audio(x, a.y, w * f, a.height, from, lerp(from, to, f))
      if (wave.length) {
        const p = stroke(
          i + 12,
          '波形',
          start + 0.01,
          end + 0.01,
          [x, a.y + a.height / 2],
          [x + w, a.y + a.height / 2],
          i
        )
        if (p?.pressed) line(p.x, a.y + 1, p.x, a.y + a.height - 1, p.tone, 1.7)
      }
    }
    // Draw each source sample at its real coordinate, including in-flight ripples.
    for (const [i, sample] of analysis.thumbs.entries()) {
      const j = rank(i, analysis.thumbs.length),
        start = 0.035 + j * 0.15
      const f = sample.time * fps,
        keeper = projectedFrame(f),
        dim = keeper ? 1 : 1 - ease(t, 0.445, 0.56)
      if (t < start || dim <= 0) continue
      const x = keeper ? xmap(f, keeper.at + f - keeper.from) : source(f),
        hh = clamp((sample.change + sample.contrast * 0.55 + 21) / 100, 0, 1) * h.height
      c.save()
      c.globalAlpha = dim
      box(x, h.y + h.height - hh, Math.min(5, (W / analysis.thumbs.length) * 0.7), hh, '#8295ab', 1)
      c.restore()
    }
    if (t < 0.46) {
      const inspectors = Math.min(6, analysis.thumbs.length)
      for (let i = 0; i < inspectors; i++) {
        const start = 0.093 + i * 0.018,
          stamp = rank(i, inspectors)
        const thumb = bankFor(stamp * N)
        const p = stroke(
          22 + i,
          '抽帧',
          start,
          start + 0.108,
          middle(thumb),
          [source(stamp * N), h.y + h.height * 0.55],
          i
        )
        if (p?.pressed) {
          outlined(thumb, p.tone)
          box(p.x - 28, p.y - 17, 55, 34, p.tone + '18', 4, p.tone)
          film(p.x - 27, p.y - 16, 53, 32, Math.max(0, N * stamp - 5), Math.min(N, N * stamp + 5), p.tone)
        }
      }
    }
    // Blades travel across picture AND linked audio. A fragment is lifted only
    // after both ends have been split, then moves with its drag handle.
    if (t >= 0.26) {
      for (const [i, part] of parts.entries()) {
        const { from, to, at, index, remove } = part
        let x = remove ? source(from) : xmap(from, at)
        let w = remove ? (W * (to - from)) / N : xmap(to, at + to - from) - x
        const idx = waste.indexOf(part),
          phase = rank(Math.max(0, idx), waste.length)
        const front = 0.273 + phase * 0.098,
          drop = 0.437 + phase * 0.096,
          vanish = drop + 0.072
        if (remove && t >= vanish) continue
        const gap = t < 0.41 ? 0 : 1.6
        let y = v.y,
          zoom = 1
        if (remove && t > drop) {
          const dst = origin(idx, crew)
          const hand = stroke(idx, '移除', drop, vanish, [x + w * 0.5, y + v.height * 0.5], dst, part.id)
          if (!hand) continue
          zoom = 1 - 0.84 * smooth(hand.u)
          x = hand.x - w * zoom * 0.5
          y = hand.y - v.height * 0.5 * zoom
          w *= zoom
        }
        c.save()
        if (remove) c.globalAlpha *= 1 - ease(t, drop + 0.047, vanish)
        film(x, y, w - gap, v.height * zoom, from, to)
        audio(x, y + (a.y - v.y) * zoom, w - gap, a.height * zoom, from, to)
        if (remove && t >= front) {
          const hh = (a.y + a.height - v.y) * zoom
          box(x, y, w - gap, hh, '#e0525661', 2, '#ff8a8c')
          if (w > 9) {
            c.save()
            c.beginPath()
            c.rect(x, y, w - gap, hh)
            c.clip()
            for (let j = -hh; j < w; j += 9) line(x + j, y + hh, x + j + hh, y, '#ffb5b43e', 1.6)
            c.restore()
          }
          if (t <= drop) {
            box(x, m.y, w - 1, m.height, '#683a42', 3, '#a65861')
            text(
              '− ' + ((to - from) / fps).toFixed(2) + 's',
              x + 5,
              m.y + m.height / 2,
              '#ffbaba',
              11,
              w - 6
            )
          }
        } else if (!remove && t > 0.409 && w > 25) {
          box(x + 3, y + 3, 22, 15, '#0d1421c9')
          text(String(index + 1).padStart(2, '0'), x + 7, y + 11, 'white', 10)
        }
        c.restore()
      }
    }
    for (const [i, { at, id }] of splits.entries()) {
      const x = source(at)
      const start = 0.237 + rank(i, splits.length) * 0.136,
        hit = start + 0.044
      const upper = wave.length ? a.y + a.height : v.y + v.height
      const marker = stroke(i + 9, '切分', start, hit, [x, m.y + 1], [x, upper], id)
      if (t >= start && t < 0.54) {
        const color = marker?.tone || '#f4f9ff'
        line(x, m.y, x, lerp(m.y, upper, ramp(t, start, hit)), color, t > hit + 0.018 ? 1 : 2)
        if (marker?.pressed) box(x - 8, marker.y - 2, 16, 4, 'white', 2)
      }
      if (t >= 0.16 && t < start + 0.006) {
        const v0 = origin(i, bank)
        const approach = stroke(i + 9, '定位', start - 0.06, start - 0.002, v0, [x, m.y + 2], id)
        if (approach?.pressed) {
          line(x, r.y + r.height, x, upper, approach.tone + 'aa')
          box(approach.x - 5, approach.y - 3, 10, 7, approach.tone)
        }
      }
    }
    for (const [i, p] of waste.entries()) {
      const x = source(p.from),
        w = ((p.to - p.from) / N) * W
      const at = 0.384 + rank(i, waste.length) * 0.1
      const l = stroke(
        i,
        '选区',
        at,
        at + 0.052,
        [x, v.y + v.height / 2],
        [x + w, v.y + v.height / 2],
        p.id
      )
      if (l?.pressed) box(x, v.y, l.x - x, a.y + a.height - v.y, l.tone + '33', 2, l.tone)
      if (t > 0.425 && t < 0.549)
        stroke(i + 19, '听检', at, 0.55, [x, a.y + a.height * 0.4], [x + w, a.y + a.height * 0.4], p.id)
    }
    for (const [i, p] of keeps.entries()) {
      const { from, to, at, id } = p
      const x = xmap(from, at),
        right = xmap(to, at + to - from),
        w = right - x
      const q = rank(i, keeps.length)
      const a0 = 0.414 + q * 0.09
      const z = stroke(i + 11, '留段', a0, a0 + 0.063, [source(from), m.y + 6], [source(to), m.y + 6], id)
      if (t >= a0) {
        const ww = w * ease(t, a0, a0 + 0.063)
        box(x, m.y, ww - 2, m.height, '#2b3949', 3, z?.pressed ? z.tone : null)
        text('↳ ' + (from / fps).toFixed(2) + 's', x + 6, m.y + m.height / 2, '#a9caea', 11, ww - 9)
      }
      for (const [j, row] of [v, ...(wave.length ? [a] : [])].entries()) {
        const k = j === 0 ? 0.38 : 0.68,
          yy = row.y + row.height * k
        const hand = stroke(
          i + 6 + j * 10,
          j ? '声轨' : '吸附',
          0.549,
          0.722,
          [lerp(source(from), source(to), k), yy],
          [lerp(dest(at), dest(at + to - from), k), yy],
          id
        )
        if (hand?.pressed) {
          hand.x = x + w * k
          hand.y = yy
          box(x, row.y, w - 2, row.height, hand.tone + '14', 3, hand.tone)
          box(x, row.y + row.height * 0.26, 3, row.height * 0.48, hand.tone, 1)
          line(dest(at), r.y + r.height, dest(at), row.y + row.height, hand.tone + '80')
        }
        const seek = 0.814 + q * 0.085 + j * 0.021
        const monitor = stroke(
          i + j * 11,
          j ? '检查' : '预览',
          seek,
          seek + 0.067,
          [x, yy],
          [right - 1, yy],
          id
        )
        if (monitor?.pressed) line(monitor.x, row.y, monitor.x, row.y + row.height, monitor.tone, 2)
      }
      if (wave.length && p.fade && t > 0.61) {
        for (let d = 0; d < 2; d++) {
          const left = d === 0,
            start = 0.694 + q * 0.108 + d * 0.025
          const action = commands.get(p.fade)
          const ms = Math.round(((left ? action.inSamples : action.outSamples) * 1000) / action.rate)
          const anchor = left ? x : right - 2,
            end = anchor + (left ? 1 : -1) * Math.max(4, Math.min(w * 0.45, (ms * fps * W) / (1000 * M)))
          const y1 = a.y + 4,
            y2 = a.y + a.height - 3
          const p0 = stroke(
            i + 8 + d * 8,
            left ? '淡入' : '淡出',
            start,
            start + 0.048,
            [anchor, y2],
            [end, y1],
            p.fade
          )
          if (t >= start && t < 0.95 && w > 8) {
            const z = ease(t, start, start + 0.048)
            line(anchor, y2, lerp(anchor, end, z), lerp(y2, y1, z), '#a4e2ed', 1.4)
            box(lerp(anchor, end, z) - 2, lerp(y2, y1, z) - 2, 4, 4, '#d4f2f8')
            if (p0?.pressed) text(ms + ' ms', anchor + (left ? 5 : -38), y1 + 8, '#ecfcff', 10)
          }
        }
      }
    }
    // Place actual captions. Long programmes still draw every destination, but
    // only show a readable selection of simultaneous hands.
    for (const [i, cue] of captions.entries()) {
      const q = rank(i, captions.length)
      const start = 0.578 + q * 0.215,
        end = start + 0.087
      if (t < start - 0.035) continue
      const x = dest(cue.start * fps),
        w = Math.max(1, dest(cue.end * fps) - x - 1.5)
      const originPoint = origin(i + 2, crew)
      if (t < end && captions.length > 28 && i % Math.ceil(captions.length / 28) !== 0) continue
      const p = stroke(i, '字幕', start, end, originPoint, [x + w * 0.35, s.y + s.height * 0.5], cue.seq)
      if (t >= start && t < end && p) {
        const ww = lerp(Math.min(155, w), w, smooth(p.u))
        const xx = p.x - 0.35 * ww,
          yy = p.y - s.height * 0.5
        box(x, s.y, w, s.height, '#7669bc26', 3, p.tone)
        box(xx, yy, ww, s.height, '#574177', 4, p.tone)
        text(cue.text, xx + 5, p.y, 'white', 11, ww - 8)
      } else if (t >= end) {
        box(x, s.y, w, s.height, '#504361', 3, '#827392')
        text(cue.text, x + 6, s.y + s.height / 2, '#f4eafe', 11, w - 10)
        const p1 = stroke(
          i + 20,
          '对齐',
          end,
          end + 0.049,
          [x, s.y + s.height * 0.7],
          [x + w, s.y + s.height * 0.7],
          cue.seq
        )
        if (p1?.pressed) line(p1.x, s.y, p1.x, s.y + s.height, p1.tone, 1.65)
      }
    }
    // Pinned titles and punch-ins are compiled from the same commands as
    // the export. Extend each visible mark to the real out point.
    if (t > 0.64)
      for (const [group, list, lane, task] of [
        ['graphic', cards, s, '动效'],
        ['reframe', closeups, v, '近景'],
      ]) {
        if (!lane || lane.height < 5) continue
        for (const [i, action] of list.entries()) {
          const graphic = group === 'graphic',
            shot = action.shot,
            scene = action.scene
          const left = dest(graphic ? scene.start * fps : shot.at)
          const right = dest(graphic ? scene.end * fps : shot.at + shot.frames)
          const y = lane.y + lane.height - 3
          const start = (graphic ? 0.685 : 0.721) + rank(i, list.length) * 0.175
          const end = start + Math.min(0.06, 0.5 / list.length)
          if (t < start - 0.035) continue
          const hand =
            i % Math.max(1, Math.ceil(list.length / 16)) === 0
              ? stroke(
                  i + (graphic ? 12 : 16),
                  task,
                  start,
                  end,
                  [left, y],
                  [right, y],
                  action.id,
                  group + i
                )
              : null
          if (t < start) continue
          const x = lerp(left, right, ease(t, start, end))
          const color = hand?.pressed ? hand.tone : graphic ? '#e2b170' : '#7fb2e6'
          if (hand?.pressed) {
            hand.x = x
            hand.y = y
          }
          box(left, y, Math.max(1, x - left - 1), 2, color, 1)
          if (hand?.pressed || x - left > 8) box(left, y - 3, 2, 5, color, 1)
          if (!graphic && x - left > 58) {
            box(left + 3, y - 16, 46, 14, '#111b29dd', 3)
            text((shot.zoom * 100).toFixed(1) + '%', left + 6, y - 9, '#cfdef7', 10, 42)
          }
        }
      }
    // A placement travels from the exact asset card to its output lane.
    // All targets come from the same ledger passed into FFmpeg.
    for (const [i, clip] of (tape.layers || []).entries()) {
      const lane = rects[clip.track],
        item = rects.assets?.[clip.asset + '-' + clip.revision] || rects.assets?.[clip.asset]
      if (!lane?.width || !item) continue
      const start = 0.582 + (clip.at / M) * 0.195 + (clip.track.startsWith('a') ? 0.009 : 0),
        end = start + Math.min(0.106, 0.95 / tape.layers.length)
      const x = dest(clip.at),
        w = Math.max(2, dest(clip.at + clip.frames) - x - 1),
        y = lane.y,
        h = lane.height
      const hand = stroke(
        i + 25,
        { v2: '叠加', v3: '画中画', a2: '配乐', a3: '音效' }[clip.track],
        start,
        end,
        middle(item.rect),
        [x + w * 0.42, y + h * 0.5],
        clip.seq,
        'placed-' + clip.seq
      )
      const tile = (x, y, w, h, tone) => {
        box(x, y, w, h, clip.track[0] === 'v' ? '#2e4562' : '#22444c', 4, tone)
        if (clip.track.startsWith('a') && item.wave?.length && w > 5) {
          const data = waveBars(item.wave, Math.round(item.duration * fps), clip, Math.ceil(w / 3))
          c.fillStyle = '#89b9dc'
          data.forEach((v, i) => {
            const h1 = Math.max(1, (h - 2) * v)
            c.fillRect(x + 3 * i + 1, y + (h - h1) / 2, 1.8, h1)
          })
          if (w > 72) {
            box(x, y, Math.min(w, Math.min(120, item.name.length * 12 + 12)), h, '#152e47bb')
            text(item.name, x + 5, y + h / 2, '#f6f7ff', 11, w - 10)
          }
        } else if (item.image?.naturalWidth && w > 5) {
          const iw = Math.min(w * 0.55, h * (item.image.naturalWidth / item.image.naturalHeight))
          c.drawImage(item.image, x + 1, y + 1, Math.max(iw - 1, 1), Math.max(h - 2, 1))
          text(item.name, x + iw + 5, y + h / 2, '#f6f7ff', 11, w - iw - 10)
        }
      }
      if (hand?.pressed) {
        if (hand.u < 0.32) outlined(item.rect, hand.tone)
        const k = smooth(hand.u),
          ww = lerp(item.rect.width, w, k),
          hh = lerp(item.rect.height, h, k)
        box(x, y, w, h, hand.tone + '17', 3, hand.tone)
        tile(hand.x - ww * 0.42, hand.y - hh * 0.5, ww, hh, hand.tone)
      } else if (t >= end) tile(x, y, w, h, '#7699c3')
      snap('asset' + clip.seq, end, clip.track[0] === 'v' ? 857 : 674)
    }
    if (t > 0.89) {
      const p = stroke(23, '验收', 0.899, 0.982, [L, r.y + 9], [L + W, r.y + 9], 999)
      if (p)
        line(
          p.x,
          r.y + 8,
          p.x,
          Math.max(a.y + a.height, ...(tape.layers || []).map((l) => rects[l.track]?.bottom || 0)),
          '#ecf3fc',
          1.4
        )
    }
    const hands = [...active.values()].filter((p) => p.alpha > 0)
    const short =
      width < 750
        ? hands.filter((h, i) => i % 3 === 0 || ['配乐', '叠加', '音效', '画中画'].includes(h.task))
        : hands
    for (const h of short) used.push([h.x - 2, h.y - 2, h.x + 11, h.y + 15])
    for (const h of short) pointer(h)
    return { active: short.length, phase: phaseAt(t) }
  }
}
