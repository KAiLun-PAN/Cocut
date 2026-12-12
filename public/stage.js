import { waveBars } from './multitrack.js'
import { paintMark, markPath } from './mark.js'
import { handles, reviewRows, rippleStart, rippleEnd } from './gestures.js'
import { choreography } from './motion.js'
// The same action tape drives a Canvas inspector and the command-line demo.
// Pointer paths borrow Screen Swarm's stroke rhythm. All destinations, carries,
// blade passes, removed strips and snapped positions come from the current edit.
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v))
const lerp = (a, b, t) => a + (b - a) * t
const ramp = (t, a, b) => clamp((t - a) / (b - a))
const smooth = (u) => u * u * (3 - 2 * u)
const ease = (t, a, b) => smooth(ramp(t, a, b))
const rank = (i, n) => (n <= 1 ? 0.4 : i / (n - 1))
const font = '-apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif'
export function phaseAt(t) {
  return t < 0.19
    ? '选取素材'
    : t < 0.244
      ? '定位剪点'
      : t < 0.424
        ? '拆分音画'
        : t < rippleStart
          ? '移除废段'
          : t < rippleEnd
            ? '磁吸合并'
            : t < 0.91
              ? '对齐声画与字幕'
              : '逐段核验'
}
export function stage({
  ctx: c,
  tape,
  analysis,
  motion,
  images,
  click = () => {},
  mark = new Path2D(markPath),
  seconds,
}) {
  const { frames: N, output: M, parts, reels, splits, captions } = tape
  const { wave } = analysis.audio
  const cards = tape.actions.filter((a) => a.op === 'graphic')
  const closeups = tape.actions.filter((a) => a.op === 'reframe')
  const keeps = parts.filter((p) => !p.remove),
    waste = parts.filter((p) => p.remove)
  const grabs = new Set()
  let now, scale, width, height, used, labels, sample, layout, jobs
  function job(task, key) {
    return jobs.get(task + ':' + key)
  }
  function worker(task, key) {
    return job(task, key)?.hand
  }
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
      [14, 16],
      [-w - 4, 16],
      [4, -h - 4],
      [-w - 9, -h - 5],
      [3, 24],
      [-w, -h - 14],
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
  function pointer({ id, x, y, alpha, size, tone, pressed, pulse, trail }) {
    const pointerScale = scale * size * (pressed ? 0.94 : 1)
    c.save()
    c.globalAlpha = alpha
    if (pulse >= 0 && pulse < 1) {
      c.globalAlpha = alpha * 0.5 * (1 - pulse)
      c.strokeStyle = tone
      c.lineWidth = 1.2
      c.beginPath()
      c.arc(x, y, 3 + 9 * pulse, 0, Math.PI * 2)
      c.stroke()
    }
    for (const [i, p] of trail.entries()) {
      c.globalAlpha = alpha * (i ? 0.045 : 0.1)
      paintMark(c, mark, p.x, p.y, pointerScale, tone)
    }
    c.globalAlpha = alpha
    paintMark(c, mark, x, y, pointerScale, tone, true)
    if (labels) {
      const fontPx = clamp(scale * 11.7, 10, 13),
        label = '剪辑 ' + String(id + 1).padStart(2, '0')
      const w = fontPx * 3.5 + 12,
        h = fontPx + 6
      const [a, b] = placeLabel(x, y, w, h)
      box(a, b, w, h, tone, 5, '#ffffffa0')
      text(label, a + 6, b + h / 2 + 0.4, '#141824', fontPx, w - 6, 680)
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
  function inspector(panel) {
    const rows = reviewRows(panel)
    if (!rows.length || (!waste.length && !captions.length)) return
    const subtitle = captions.length && (!waste.length || now >= 0.56)
    const list = subtitle ? captions : waste
    const when = (p) => job(subtitle ? '字幕' : '移除', subtitle ? p.seq : p.id)
    const ix = Math.max(
      0,
      list.findLastIndex((p) => when(p).start <= now + 0.003)
    )
    const first = ix - (ix % rows.length)
    const { x, y, width: w, height: h } = panel
    const stamp = (n) =>
      String(Math.floor(n / 60)).padStart(2, '0') + ':' + (n % 60).toFixed(2).padStart(5, '0')
    box(x, y, w, h, '#1b1b1e', 0)
    line(x, y, x, y + h, '#0b0b0c', 2)
    text(subtitle ? '字幕' : '剪点', x + 17, y + 20, '#eeeef2', 14, 80, 650)
    text(list.length + (subtitle ? ' 句' : ' 处'), x + w - 62, y + 20, '#aaaab1', 12, 59)
    line(x + 12, y + 35, x + w - 12, y + 35, '#303033')
    for (let i = 0; i < rows.length; i++) {
      const p = list[first + i]
      if (!p) break
      const row = rows[i],
        g = when(p)
      const selected = g.start - 0.009 <= now && now < g.start + 0.011
      const from = subtitle ? p.start : p.from / analysis.meta.fps
      const to = subtitle ? p.end : p.to / analysis.meta.fps
      const done = now >= g.end
      if (selected || first + i === ix)
        box(row.x, row.y, row.width, row.height, '#303037', 5, selected ? g.hand?.tone : null)
      text(stamp(from), row.x + 10, row.y + row.height * 0.28, '#a8b3ca', 12, 86, 560)
      if (done) text('✓', row.x + row.width - 23, row.y + row.height * 0.28, '#9abde8', 13)
      const lineText = subtitle ? p.text : '移除 ' + (to - from).toFixed(2) + ' 秒'
      text(
        lineText,
        row.x + 10,
        row.y + row.height * 0.69,
        done && !subtitle ? '#9999a2' : '#eeeef2',
        clamp(w * 0.052, 12, 15),
        row.width - 20,
        selected ? 640 : 480
      )
    }
  }
  return function render(t, rects, viewport) {
    now = clamp(t)
    used = []
    if (layout !== rects || width !== viewport.width || height !== viewport.height) {
      layout = rects
      jobs = handles(tape, analysis, rects)
      sample = choreography(motion, rects, viewport, jobs.values(), seconds)
    }
    const hands = sample(now)
    for (const item of jobs.values()) {
      item.hand = null
      if (item.assigned) snap(item.id, item.end, 600 + (item.key % 8) * 103)
    }
    for (const p of hands) if (p.job) p.job.hand = p
    width = viewport.width
    height = viewport.height
    scale = clamp(width / 1550, 0.72, 1.15)
    labels = width > 720
    inspector(rects.panel)
    const { shots: v, audio: a, subs: s, marks: m, samples: h, ruler: r } = rects
    const W = v.width,
      L = v.x,
      source = (x) => L + (W * x) / N,
      dest = (x) => L + (W * x) / M
    const moving = ease(t, rippleStart, rippleEnd)
    const xmap = (x, y) => lerp(source(x), dest(y), moving)
    const fps = analysis.meta.fps
    const projectedFrame = (f) => keeps.find((k) => k.from <= f && f < k.to)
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
    // A collapsed or scrolled shelf still has a physical source for a drag.
    if (rects.floatingMain && t < 0.26) {
      const { x, y, width: w, height: h } = rects.bank[0]
      film(x, y, w, h, 0, N)
    }
    // Link the source thumbnails to a real strip of pictures and a waveform.
    for (const [i, reel] of reels.entries()) {
      const { from, to } = reel
      const { thumb, start, end, hand } = job('取景', i)
      const x = source(from),
        w = ((to - from) * W) / N
      if (hand) {
        if (hand.u < 0.3) outlined(thumb, hand.tone)
        if (hand.pressed) {
          const u = smooth(hand.u),
            cw = lerp(Math.min(132, thumb.width), w, u),
            ch = lerp(thumb.height, v.height, u)
          const x0 = hand.x - cw * lerp(0.22 + (i % 4) * 0.19, 0.53, u),
            y0 = hand.y - ch * lerp(0.31 + (i % 3) * 0.16, 0.52, u)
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
      const f = ease(t, start + 0.012, end + 0.012)
      if (wave.length && t < 0.26 && f > 0) audio(x, a.y, w * f, a.height, from, lerp(from, to, f))
      if (wave.length) {
        const p = worker('波形', i)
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
        const stamp = rank(i, inspectors)
        const { hand: p, thumb } = job('抽帧', i)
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
      for (const part of parts) {
        const { from, to, at, index, remove } = part
        let x = remove ? source(from) : xmap(from, at)
        let w = remove ? (W * (to - from)) / N : xmap(to, at + to - from) - x
        const idx = waste.indexOf(part),
          phase = rank(Math.max(0, idx), waste.length)
        const front = 0.273 + phase * 0.098
        const { start: drop, end: vanish, hand } = job('移除', part.id) || {}
        if (remove && t >= vanish) continue
        const gap = t < 0.41 ? 0 : 1.6
        let y = v.y,
          zoom = 1
        if (remove && t > drop && hand) {
          zoom = 1 - 0.84 * smooth(hand.u)
          x = hand.x - w * zoom * 0.5
          y = hand.y - v.height * 0.5 * zoom
          w *= zoom
        }
        c.save()
        if (remove) c.globalAlpha *= 1 - ease(t, lerp(drop, vanish, 0.74), vanish)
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
    for (const { at, id } of splits) {
      const x = source(at)
      const { start, end: hit, hand: marker, b } = job('切分', id)
      const upper = b[1]
      if (t >= start && t < 0.54) {
        const color = marker?.tone || '#f4f9ff'
        line(x, m.y, x, marker?.y ?? lerp(m.y, upper, ease(t, start, hit)), color, t > hit + 0.018 ? 1 : 2)
        if (marker) box(x - 8, marker.y - 2, 16, 4, 'white', 2)
      }
      const approach = worker('定位', id)
      if (approach) {
        line(x, r.y + r.height, x, upper, approach.tone + 'aa')
        box(approach.x - 5, approach.y - 3, 10, 7, approach.tone)
      }
    }
    for (const p of waste) {
      const x = source(p.from),
        l = worker('选区', p.id),
        check = worker('听检', p.id)
      if (l) box(x, v.y, l.x - x, a.y + a.height - v.y, l.tone + '33', 2, l.tone)
      if (check) line(check.x, a.y, check.x, a.y + a.height, check.tone, 1.5)
    }
    for (const p of keeps) {
      const { from, to, at, id } = p
      const x = xmap(from, at),
        right = xmap(to, at + to - from),
        w = right - x
      const { start: a0, end: a1, hand: z } = job('留段', id)
      if (t >= a0) {
        const ww = w * ease(t, a0, a1)
        box(x, m.y, ww - 2, m.height, '#2b3949', 3, z?.pressed ? z.tone : null)
        text('↳ ' + (from / fps).toFixed(2) + 's', x + 6, m.y + m.height / 2, '#a9caea', 11, ww - 9)
      }
      for (const [j, row] of [v, ...(wave.length ? [a] : [])].entries()) {
        const hand = (j && worker('声轨', id)) || worker('吸附', id)
        if (hand) {
          box(x, row.y, w - 2, row.height, hand.tone + '14', 3, hand.tone)
          box(x, row.y + row.height * 0.26, 3, row.height * 0.48, hand.tone, 1)
          line(dest(at), r.y + r.height, dest(at), row.y + row.height, hand.tone + '80')
        }
        const monitor = worker(j ? '检查' : '预览', id)
        if (monitor) line(monitor.x, row.y, monitor.x, row.y + row.height, monitor.tone, 2)
      }
      if (wave.length && p.fade && t > 0.61) {
        for (let d = 0; d < 2; d++) {
          const left = d === 0
          const {
            start,
            end: hit,
            a: [anchor, y2],
            b: [end, y1],
            hand: p0,
            ms,
          } = job(left ? '淡入' : '淡出', p.fade)
          if (t >= start && t < 0.95 && w > 8) {
            const z = ease(t, start, hit)
            line(anchor, y2, lerp(anchor, end, z), lerp(y2, y1, z), '#a4e2ed', 1.4)
            box(lerp(anchor, end, z) - 2, lerp(y2, y1, z) - 2, 4, 4, '#d4f2f8')
            if (p0?.pressed) text(ms + ' ms', anchor + (left ? 5 : -38), y1 + 8, '#ecfcff', 10)
          }
        }
      }
    }
    // Place actual captions. Long programmes still draw every destination, but
    // only show a readable selection of simultaneous hands.
    for (const cue of captions) {
      const { start, end, hand: p } = job('字幕', cue.seq)
      if (t < start) continue
      const x = dest(cue.start * fps),
        w = Math.max(1, dest(cue.end * fps) - x - 1.5)
      if (p) {
        const ww = lerp(clamp(cue.text.length * 11 + 16, 55, 155), w, smooth(p.u))
        const xx = p.x - 0.35 * ww,
          yy = p.y - s.height * 0.5
        box(x, s.y, w, s.height, '#7669bc26', 3, p.tone)
        box(xx, yy, ww, s.height, '#574177', 4, p.tone)
        text(cue.text, xx + 5, p.y, 'white', 11, ww - 8)
      } else if (t >= end) {
        box(x, s.y, w, s.height, '#504361', 3, '#827392')
        text(cue.text, x + 6, s.y + s.height / 2, '#f4eafe', 11, w - 10)
        const p1 = worker('对齐', cue.seq)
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
        for (const action of list) {
          const graphic = group === 'graphic',
            shot = action.shot
          const {
            start,
            end,
            hand,
            a: [left, y],
            b: [right],
          } = job(task, action.id)
          if (t < start) continue
          const x = hand?.x ?? lerp(left, right, ease(t, start, end))
          const color = hand ? hand.tone : graphic ? '#e2b170' : '#7fb2e6'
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
    for (const clip of tape.layers || []) {
      const lane = rects[clip.track]
      const placement = job({ v2: '叠加', v3: '画中画', a2: '配乐', a3: '音效' }[clip.track], clip.seq)
      if (!placement) continue
      const { end, hand, item } = placement
      const x = dest(clip.at),
        w = Math.max(2, dest(clip.at + clip.frames) - x - 1),
        y = lane.y,
        h = lane.height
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
      if (item.floating && t >= placement.start - 0.035 && t < placement.start + 0.014) {
        const rect = item.rect
        tile(rect.x, rect.y, rect.width, rect.height, hand?.tone || '#7699c3')
      }
      if (hand?.pressed) {
        if (hand.u < 0.32) outlined(item.rect, hand.tone)
        const k = smooth(hand.u),
          ww = lerp(item.rect.width, w, k),
          hh = lerp(item.rect.height, h, k)
        box(x, y, w, h, hand.tone + '17', 3, hand.tone)
        tile(hand.x - ww * 0.42, hand.y - hh * 0.5, ww, hh, hand.tone)
      } else if (t >= end) tile(x, y, w, h, '#7699c3')
    }
    if (t > 0.89) {
      const p = worker('验收', 0)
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
    // Hover feedback is read-only. It never schedules a sound or a new edit.
    for (const p of hands) {
      if (p.kind !== 'c') continue
      const { x, y, tone } = p
      const hit = (row) =>
        row && x >= row.x && x <= row.x + row.width && y >= row.y && y <= row.y + row.height
      const row = [r, h, m, v, a].find(hit)
      if (row) line(x, row.y, x, row.y + row.height, tone + 'bf', 1.5)
      else {
        const tile = [
          ...rects.bank,
          ...Object.values(rects.assets || {})
            .filter((item) => !item.floating)
            .map((item) => item.rect),
        ].find(hit)
        if (tile) outlined(tile, tone)
      }
    }
    for (const p of hands) used.push([p.x - 3, p.y - 2, p.x + 19 * scale, p.y + 20 * scale])
    for (const h of hands) pointer(h)
    return { active: hands.length, phase: phaseAt(t) }
  }
}
