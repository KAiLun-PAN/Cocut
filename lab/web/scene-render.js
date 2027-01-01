// Draws what the scene text says, one frame at a time, and reports where
// each element ended up so the monitor can pick, outline and drag it.
// Lengths in the text are pixels of a 720-high frame. Positions are 0 to 1.
export const sceneEngine = (() => {
  const unit = (v) => Math.max(0, Math.min(1, v))
  const ramp = (t, a, b) => unit((t - a) / (b - a || 1e-6))
  const out = (f) => 1 - (1 - f) ** 3
  const soft = (f) => f * f * (3 - 2 * f)
  const num = (v, d) => (Number.isFinite(v) ? v : d)
  const faces = {
    display: '"Helvetica Neue", Arial, sans-serif',
    sans: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", "Helvetica Neue", sans-serif',
    serif: '"Songti SC", "Noto Serif SC", Georgia, serif',
    mono: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
  }
  const alpha = (color, a) => {
    const m = /^#([\da-f]{6})/i.exec(color || '')
    return m
      ? '#' +
          m[1] +
          Math.round(unit(a) * 255)
            .toString(16)
            .padStart(2, '0')
      : color
  }

  const shapes = {
    // Inline path data only, in a 100 × 100 viewBox. A path can reference
    // palette keys on the element so controls can recolor several layers.
    vector(p, e) {
      const size = Math.max(1, num(p.size, 200)) * e.u
      const x = num(p.x, 0.5) * e.W - size / 2
      const y = num(p.y, 0.5) * e.H - size / 2
      const paint = (key) => (typeof p[key] === 'string' ? p[key] : key)
      return {
        box: { x, y, w: size, h: size },
        paint(c) {
          if (!Array.isArray(p.paths) || !e.Path) return
          c.translate(x, y)
          c.scale(size / 100, size / 100)
          for (const layer of p.paths) {
            if (typeof layer?.d !== 'string') continue
            const path = new e.Path(layer.d)
            if (layer.fill) {
              c.fillStyle = paint(layer.fill)
              c.fill(path)
            }
            if (layer.stroke) {
              c.strokeStyle = paint(layer.stroke)
              c.lineWidth = num(layer.width, 1)
              c.stroke(path)
            }
          }
        },
      }
    },
    sky(p, e) {
      return {
        box: { x: 0, y: 0, w: e.W, h: e.H },
        paint(c) {
          const g = c.createLinearGradient(0, 0, 0, e.H)
          g.addColorStop(0, p.top || '#101c42')
          g.addColorStop(unit(num(p.split, 0.55)), p.mid || p.top || '#876693')
          g.addColorStop(1, p.bottom || p.mid || '#ffb469')
          c.fillStyle = g
          c.fillRect(0, 0, e.W, e.H)
        },
      }
    },
    stars(p, e) {
      const count = Math.round(unit(num(p.count, 330) / 2000) * 2000),
        size = num(p.size, 1),
        color = p.color || '#ebe0d7'
      return {
        box: { x: 0, y: 0, w: e.W, h: 490 * e.u },
        hit: () => false,
        paint(c) {
          for (let i = 1; i < count; i++) {
            c.fillStyle = alpha(color, (75 + (i % 78)) / 255)
            c.beginPath()
            c.arc(
              ((((Math.sin(i * 99) + 1) * 1347 + i * 31) % 1280) / 1280) * e.W,
              ((i * i * 19.87) % 490) * e.u,
              (0.45 + (i % 8) / 15) * size * e.u,
              0,
              7
            )
            c.fill()
          }
        },
      }
    },
    sun(p, e) {
      const drift = Array.isArray(p.drift) ? p.drift : [0, 0]
      const x = (num(p.x, 0.5) + num(drift[0], 0) * e.p) * e.W,
        y = (num(p.y, 0.5) + num(drift[1], 0) * out(ramp(e.t, 0, e.dur * 0.9))) * e.H
      const r = num(p.r, 117) * e.u,
        glow = num(p.glow, 390) * e.u
      const color = p.color || '#fff0b9'
      return {
        box: { x: x - r, y: y - r, w: 2 * r, h: 2 * r },
        hit: (px, py) => Math.hypot(px - x, py - y) <= r + 6 * e.u,
        paint(c) {
          if (glow > r) {
            const g = c.createRadialGradient(x, y, r * 0.2, x, y, glow)
            const tone = p.glowColor || '#ffb486'
            g.addColorStop(0, alpha(tone, 0.67))
            g.addColorStop(0.25, alpha(tone, 0.39))
            g.addColorStop(1, alpha(tone, 0))
            c.fillStyle = g
            c.beginPath()
            c.arc(x, y, glow, 0, 7)
            c.fill()
          }
          const rays = Math.round(num(p.rays, 48))
          c.strokeStyle = alpha(color, 0.39)
          c.lineWidth = 1.5 * e.u
          for (let i = 0; i < rays; i++) {
            const a = (i / rays) * Math.PI * 2,
              inner = r * 1.34,
              reach =
                inner +
                r * (i % 4 === 0 ? 0.21 : 0.085) * soft(ramp(e.t, 0.19 + i * 0.014, 0.38 + i * 0.014))
            c.beginPath()
            c.moveTo(x + inner * Math.cos(a), y + inner * Math.sin(a))
            c.lineTo(x + reach * Math.cos(a), y + reach * Math.sin(a))
            c.stroke()
          }
          c.fillStyle = color
          c.beginPath()
          c.arc(x, y, r, 0, 7)
          c.fill()
          const bands = Math.round(num(p.bands, 15))
          if (bands > 0) {
            c.save()
            c.beginPath()
            c.arc(x, y, r, 0, 7)
            c.clip()
            c.strokeStyle = p.bandColor || '#45527666'
            c.lineWidth = (1.7 * r) / 117
            const k = r / 117
            for (let i = 0; i < bands; i++) {
              const cx = x + Math.sin(e.t * 0.6 + i) * 18 * k,
                by = y + (3 + i * 6) * k
              c.beginPath()
              c.moveTo(cx - (75 + i * 4) * k, by)
              c.lineTo(cx + (139 - i * 1.1) * k, by)
              c.stroke()
            }
            c.restore()
          }
        },
      }
    },
    ridge(p, e) {
      const n = num(p.speed, 1),
        amp = num(p.amp, 1),
        base = num(p.base, 0.7) * e.H
      const at = (px) => {
        const q = (px / e.W) * 1280 - 60 * e.p * n + 38 * n
        return (
          base +
          amp *
            e.u *
            (41 * Math.sin(q * 0.008 + n) +
              36 * Math.sin(q * 0.0045 * n + 0.82) +
              12 * Math.sin(q * 0.027 + 3 * n) +
              4 * Math.cos(q * 0.073 * n) +
              3 * Math.sin(q * 0.166 * n))
        )
      }
      const top = base - 96 * amp * e.u
      return {
        box: { x: 0, y: top, w: e.W, h: Math.max(8, e.H - top) },
        hit: (px, py) => py >= at(px),
        paint(c) {
          c.beginPath()
          c.moveTo(0, e.H)
          for (let px = 0; px <= e.W + 3; px += 2 * e.u) c.lineTo(px, at(px))
          c.lineTo(e.W, e.H)
          c.closePath()
          c.fillStyle = p.color || '#575174'
          c.fill()
        },
      }
    },
    text(p, e, el, c) {
      const size = num(p.size, 48) * e.u,
        spacing = num(p.spacing, 0) * e.u
      const chars = [...(el.text ?? '')]
      c.font = num(p.weight, 600) + ' ' + size + 'px ' + (faces[p.face] || faces.sans)
      const widths = chars.map((ch) => c.measureText(ch).width)
      const plain = !spacing && !['stagger', 'type'].includes(p.enter)
      const measured = plain
        ? c.measureText(chars.join('')).width
        : widths.reduce((a, b) => a + b, 0) + spacing * Math.max(0, chars.length - 1)
      const width = p.maxWidth > 0 ? Math.min(measured, p.maxWidth * e.W) : measured
      const x = num(p.x, 0.5) * e.W,
        y = num(p.y, 0.5) * e.H
      const delay = num(p.delay, 0),
        dur = num(p.dur, 0.63)
      const slide = p.enter === 'slide' ? out(ramp(e.t, delay, delay + dur)) : 1
      // Measure and pick the text at its animated position, including while paused.
      const left =
        (p.align === 'center' ? x - width / 2 : p.align === 'right' ? x - width : x) +
        65 * e.u * (1 - slide)
      const box = { x: left, y: y - size * 0.6, w: Math.max(width, size * 0.3), h: size * 1.2 }
      return {
        box,
        paint(c) {
          if (width < measured) {
            c.translate(left, 0)
            c.scale(width / measured, 1)
            c.translate(-left, 0)
          }
          c.font = num(p.weight, 600) + ' ' + size + 'px ' + (faces[p.face] || faces.sans)
          c.textBaseline = 'middle'
          c.textAlign = 'left'
          c.fillStyle = p.color || '#ffffff'
          const base = c.globalAlpha
          if (p.enter === 'stagger' || p.enter === 'type') {
            let at = left
            chars.forEach((ch, i) => {
              const f =
                p.enter === 'type'
                  ? e.t >= delay + (i + 1) * (dur / Math.max(1, chars.length))
                    ? 1
                    : 0
                  : out(ramp(e.t, delay + 0.16 + i * 0.057, delay + 0.59 + i * 0.057))
              if (f > 0) {
                c.globalAlpha = base * f
                c.fillText(ch, at, y + (p.enter === 'type' ? 0 : size * 0.74 * (1 - f)))
              }
              at += widths[i] + spacing
            })
            c.globalAlpha = base
            return
          }
          const f = p.enter === 'fade' || p.enter === 'rise' ? out(ramp(e.t, delay, delay + dur)) : slide
          if (p.enter === 'rise') {
            c.save()
            c.beginPath()
            c.rect(box.x - size, box.y - size * 0.1, box.w + 2 * size, box.h + size * 0.2)
            c.clip()
          } else c.globalAlpha = base * f
          const dy = p.enter === 'rise' ? size * 1.16 * (1 - f) : 0
          if (plain) c.fillText(chars.join(''), left, y + dy)
          else {
            let at = left
            chars.forEach((ch, i) => {
              c.fillText(ch, at, y + dy)
              at += widths[i] + spacing
            })
          }
          if (p.enter === 'rise') c.restore()
          c.globalAlpha = base
        },
      }
    },
    line(p, e) {
      const x = num(p.x, 0.4) * e.W,
        y = num(p.y, 0.5) * e.H,
        w = num(p.w, 0.2) * e.W
      const width = num(p.width, 2) * e.u,
        dot = num(p.dot, 0) * e.u
      const f = Array.isArray(p.grow) ? out(ramp(e.t, num(p.grow[0], 0), num(p.grow[1], 1))) : 1
      const half = Math.max(width / 2, dot, 5 * e.u)
      return {
        box: { x, y: y - half, w, h: 2 * half },
        paint(c) {
          c.strokeStyle = c.fillStyle = p.color || '#ffffff'
          c.lineWidth = width
          c.beginPath()
          c.moveTo(x, y)
          c.lineTo(x + w * f, y)
          c.stroke()
          if (dot) {
            c.beginPath()
            c.arc(x + w * f, y, dot * f, 0, 7)
            c.fill()
          }
        },
      }
    },
    birds(p, e) {
      const k = num(p.size, 1) * e.u,
        speed = num(p.speed, 1),
        count = Math.max(1, Math.round(num(p.count, 4)))
      const ox = num(p.x, 0.5) * e.W,
        oy = num(p.y, 0.3) * e.H
      const each = []
      for (let i = 0; i < count; i++)
        each.push([
          ox + (34 * i + 37 * e.t * speed) * k,
          oy + (19 * Math.sin(i * 4) - 11 * e.t * speed) * k,
          11 * Math.sin(e.t * 5 + i) * k,
        ])
      const xs = each.map((b) => b[0]),
        ys = each.map((b) => b[1])
      const x0 = Math.min(...xs) - 15 * k,
        y0 = Math.min(...ys) - 14 * k
      return {
        box: { x: x0, y: y0, w: Math.max(...xs) + 15 * k - x0, h: Math.max(...ys) + 14 * k - y0 },
        paint(c) {
          c.strokeStyle = p.color || '#131d35'
          c.lineWidth = 2.6 * k
          c.lineCap = 'round'
          for (const [x, y, flap] of each) {
            c.beginPath()
            c.moveTo(x - 13 * k, y + flap)
            c.quadraticCurveTo(x - 7 * k, y - 4 * k, x, y + 2 * k)
            c.quadraticCurveTo(x + 8 * k, y - 4 * k, x + 13 * k, y + flap)
            c.stroke()
          }
        },
      }
    },
    rect(p, e) {
      const w = num(p.w, 0.2) * e.W,
        h = num(p.h, 0.1) * e.H
      const x = num(p.x, 0.5) * e.W - w / 2,
        y = num(p.y, 0.5) * e.H - h / 2
      return {
        box: { x, y, w, h },
        paint(c) {
          c.fillStyle = p.color || '#ffffff'
          c.beginPath()
          c.roundRect(x, y, w, h, Math.min(num(p.radius, 0) * e.u, w / 2, h / 2))
          c.fill()
        },
      }
    },
    circle(p, e) {
      const r = num(p.r, 40) * e.u,
        x = num(p.x, 0.5) * e.W,
        y = num(p.y, 0.5) * e.H
      return {
        box: { x: x - r, y: y - r, w: 2 * r, h: 2 * r },
        hit: (px, py) => Math.hypot(px - x, py - y) <= r + 4 * e.u,
        paint(c) {
          c.fillStyle = p.color || '#ffffff'
          c.beginPath()
          c.arc(x, y, r, 0, 7)
          c.fill()
        },
      }
    },
  }

  // range(scene) gives the scene's seconds on the timeline, or nothing when
  // the clip it follows is gone.
  function paint(c, model, { time, W, H, range, Path = globalThis.Path2D }) {
    const found = []
    if (!model?.ok) return found
    for (const scene of model.scenes) {
      const span = range(scene)
      if (!span || time < span[0] || time >= span[1]) continue
      const t = time - span[0],
        dur = Math.max(0.01, span[1] - span[0])
      const e = { W, H, u: H / 720, t, dur, p: t / dur, Path }
      // Apply the same scene motion to paint, hit targets and drag handles.
      const travel = (time, seconds) => (seconds > 0 ? 1 - (1 - unit(time / seconds)) ** 4 : 1)
      const { slideIn, slideOut, slideX } = scene.opts
      const dx = W * num(slideX, 0) * (1 - travel(t, slideIn) * travel(dur - t, slideOut))
      for (const el of scene.elements) {
        const p = el.now,
          make = shapes[el.type]
        if (!known(el.type) || p.hidden) continue
        if (Array.isArray(p.at) && (t < num(p.at[0], 0) || t >= num(p.at[1], dur))) continue
        const shape = make(p, e, el, c)
        const dy = H * num(p.floatY, 0) * Math.sin(t * num(p.floatSpeed, 1) + num(p.floatPhase, 0))
        const b = { ...shape.box, x: shape.box.x + dx, y: shape.box.y + dy },
          cx = b.x + b.w / 2,
          cy = b.y + b.h / 2
        const angle = (num(p.rotate, 0) * Math.PI) / 180,
          scale = Math.max(0.01, num(p.scale, 1))
        c.save()
        c.globalAlpha = unit(num(p.opacity, 1))
        if (angle || scale !== 1) {
          c.translate(cx, cy)
          c.rotate(angle)
          c.scale(scale, scale)
          c.translate(-cx, -cy)
        }
        if (dx || dy) c.translate(dx, dy)
        shape.paint(c)
        c.restore()
        const cos = Math.cos(angle),
          sin = Math.sin(angle)
        const place = (x, y) => [
          cx + ((x - cx) * cos - (y - cy) * sin) * scale,
          cy + ((x - cx) * sin + (y - cy) * cos) * scale,
        ]
        found.push({
          el,
          id: el.id,
          box: b,
          cx,
          cy,
          angle,
          scale,
          corners: [
            place(b.x, b.y),
            place(b.x + b.w, b.y),
            place(b.x + b.w, b.y + b.h),
            place(b.x, b.y + b.h),
          ],
          hit(px, py) {
            const localX = (px - cx) / scale,
              localY = (py - cy) / scale
            const lx = cx + localX * cos + localY * sin,
              ly = cy - localX * sin + localY * cos
            if (shape.hit) return shape.hit(lx - dx, ly - dy)
            const pad = 5 * e.u
            return lx >= b.x - pad && lx <= b.x + b.w + pad && ly >= b.y - pad && ly <= b.y + b.h + pad
          },
        })
      }
    }
    return found
  }
  const known = (type) => Object.hasOwn(shapes, type)

  // A bound overlay replaces only its own visual at the same stack position.
  // Primary shots, captions and audio are timing anchors, never replacements.
  // Use the original timeline for stills too (seeked inputs start at zero).
  function planes(model, clips, fps) {
    if (!model?.ok) return []
    const byId = new Map(clips.map((c) => [c.id, c]))
    const spans = new Map()
    const groups = new Map()
    const range = (scene) => spans.get(scene)
    for (const scene of model.scenes) {
      if (!scene.elements.some((el) => known(el.type))) continue
      const { clip, at } = scene.opts
      const bound = typeof clip === 'string'
      const c = bound && byId.get(clip)
      if (bound && !c) continue
      const span = c ? [c.at / fps, (c.at + c.frames) / fps] : at
      if (!Array.isArray(span) || span.length !== 2 || !span.every(Number.isFinite) || span[1] <= span[0])
        continue
      spans.set(scene, span)
      const track = c && /^v\d+$/.test(c.track) && c.track !== 'v1' ? c.track : 'free'
      if (!groups.has(track)) {
        const opacity = (s) => (track === 'free' ? 1 : unit(num(byId.get(s.opts.clip)?.opacity, 1)))
        const scenes = []
        const active = (t) =>
          scenes.find((s) => {
            const [a, b] = range(s)
            return a <= t && t < b
          })
        groups.set(track, { ok: true, track, scenes, range, opacity, active })
      }
      groups.get(track).scenes.push(scene)
    }
    return [...groups.values()]
  }
  return { paint, known, planes }
})()
