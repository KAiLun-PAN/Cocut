// Shared by Studio and the FFmpeg overlay stream. Layout units use the
// shorter side of the frame. No asset-specific text or time codes live here.
import { tools, ease, step, smooth, clamp, spring, family } from './painter.js'
import { calendarNumber, keyPhrase, layoutKinds, splitTitle } from './storyboard.js'

const paper = '#faf7ed',
  ink = '#151517',
  yellow = '#ffdf5d',
  night = '#101114'
const chapterNumber = (title) => {
  const raw = title.replace(/^第/, '').match(/^([一二三四五六七八九十]|\d+)/u)?.[1]
  const n = Number(raw) || '一二三四五六七八九十'.indexOf(raw) + 1
  return n ? String(n).padStart(2, '0') : title
}
function near(items, t) {
  let a = 0,
    b = items.length
  while (a < b) {
    const i = (a + b) >> 1
    if ((items[i].solidFrom ?? items[i].start) <= t) a = i + 1
    else b = i
  }
  return items[a - 1]
}
export function titleState(edit, t) {
  const board = edit?.storyboard
  if (!board) return {}
  // A title covered by the primary shot must not suppress matching text on
  // a subtitle track that is still in front of the shot.
  const order = edit.trackOrder
  const primary = order?.indexOf('v1') ?? -1
  const m = primary >= 0 && order.indexOf('title') > primary ? null : near(board.scenes, t),
    scene = m && t < (m.solidUntil ?? m.end) ? m : null
  const row = near(edit.captions, t)
  const cue = board.style !== 'plain' && row && t < row.end + (row.exact ? 0 : 0.09) ? row : null
  return { scene, cue }
}
// Geometry in frame pixels, independent of the canvas display scale. X and
// Y anchor the last line, keeping one- and two-line subtitles on one baseline.
export function captionLayout(ctx, text, width, height, x, y) {
  const portrait = height > width * 1.18
  const k = Math.min(width, height) / 1080
  const lines = splitTitle(text, portrait ? 15 : 24, true)
  const size = (portrait ? 59 : 52) * k
  const rowHeight = (portrait ? 77 : 65) * k
  const maxWidth = Math.min(width * 0.836, 1310 * k) - (portrait ? 16 : 58) * k
  ctx.save()
  ctx.font = '700 ' + size + 'px ' + family()
  const panelWidth =
    Math.max(0, ...lines.map((line) => Math.min(maxWidth, ctx.measureText(line).width))) + size * 0.8
  ctx.restore()
  const up = (lines.length - 1) * rowHeight + size * 0.81
  const down = size * 0.71
  const px = clamp(width * (x ?? 0.5), panelWidth / 2, width - panelWidth / 2)
  const py = clamp(height * (y ?? (portrait ? 0.804 : 0.845)), up, height - down)
  return {
    lines,
    size,
    rowHeight,
    maxWidth,
    x: px,
    y: py,
    left: px - panelWidth / 2,
    top: py - up,
    width: panelWidth,
    height: up + down,
  }
}

// The two planes share the same state. Splitting them for track reordering
// must not reintroduce subtitle text already printed on the title card.
const normalized = (value) => value?.replace(/[\p{P}\s]/gu, '')
function repeatsTitle(cue, scene) {
  if (!scene) return false
  const { title, lines, kind } = scene
  if (kind === 'speaker' || kind === 'metric' || !layoutKinds.includes(kind)) return false
  const text = normalized(cue.text)
  if (kind === 'switch' || kind === 'stamp') return normalized(lines[0] || title) === text
  return [title, ...lines, lines.join('')].some((x) => normalized(x) === text)
}

export function drawTitles(c, t, width, height, edit, state = titleState(edit, t), onText, layer) {
  const { cue, scene: m } = state
  const showTitle = m && layer !== 'sub'
  const showCaption = cue && layer !== 'title' && !repeatsTitle(cue, m)
  if (!showTitle && !showCaption) return
  let source = m?.cue
  const { box, circle, rule, label, transform, reveal, hole, caption } = tools(
    c,
    onText && ((...bounds) => onText(source, ...bounds))
  )
  const k = Math.min(width, height) / 1080,
    W = width / k,
    H = height / k,
    cx = W / 2,
    cy = H / 2,
    portrait = H > W * 1.18
  const span = Math.min(W * 0.836, 1310),
    left = cx - span / 2,
    right = cx + span / 2
  const framePad = portrait ? 75 : 88
  c.save()
  c.scale(k, k)
  const bold = (str, x, y, size, color, max = span, align = 'center', face = 'sans') => {
    if (!str) return
    label(str, x, y, size, color, { max, align, face, weight: 780, stroke: Math.min(3, size * 0.024) })
  }
  const body = (str, x, y, size, color, max = span, align = 'center') =>
    label(str, x, y, size, color, { max, align, weight: 600 })
  const mono = (str, x, y, size, color, max = span, align = 'left') =>
    label(str, x, y, size, color, { max, align, weight: 640, face: 'mono' })
  const measure = (str, size) => {
    c.font = '770 ' + size + 'px ' + family()
    return c.measureText(str).width
  }
  function shadow(fn) {
    c.save()
    c.shadowColor = '#00000048'
    c.shadowBlur = 24 * k
    c.shadowOffsetY = 12 * k
    fn()
    c.restore()
  }
  function darken(y, to, opacity = 0.72) {
    const gradient = c.createLinearGradient(0, y, 0, to)
    gradient.addColorStop(0, 'rgba(6,7,9,0)')
    gradient.addColorStop(1, 'rgba(6,7,9,' + opacity + ')')
    box(0, y, W, H - y, gradient)
  }
  function panel(bg = night) {
    box(0, 0, W, H, bg)
    const g = c.createRadialGradient(W * 0.32, H * 0.26, 0, cx, cy, Math.max(H, W) * 0.68)
    g.addColorStop(0, bg === night ? '#ffffff0e' : '#ffffff66')
    g.addColorStop(1, bg === night ? '#0000003f' : '#6c4e0a0f')
    box(0, 0, W, H, g)
  }
  function arrow(x, y, len, color) {
    rule(x, y, x + len, y, color, 7)
    rule(x + len, y, x + len - 24, y - 22, color, 7)
    rule(x + len, y, x + len - 24, y + 22, color, 7)
  }
  const studio = edit.storyboard?.style === 'studio'
  if (showTitle) {
    const { title, lines, kind, highlight } = m
    const d = m.end - m.start,
      u = clamp(t - m.start, 0, d),
      frac = clamp(u / d),
      a = ease(u, 0, Math.min(0.18, d * 0.28))
    const pop = spring(u, 0, 0.35),
      exit = m.solidUntil == null ? smooth(u, d - 0.105, d) : 0,
      opacity = Math.min(m.solidFrom == null ? a * 1.65 : 1, 1 - exit)
    const bottom = H * (portrait ? 0.65 : 0.67)
    const two = splitTitle(title, portrait ? 8 : 12)
    const spread = two.length === 1 ? 0 : 1
    const plate = (text, x, y, size, max = span, angle = -0.03, col = yellow, fg = ink) => {
      const w = Math.min(max, measure(text, size) + 96),
        h = size * 1.5
      transform(x, y, angle, 1, () => {
        shadow(() => box(-w / 2, -h / 2, w, h, col, 12))
        bold(text, 0, 2, size, fg, w - 70)
      })
    }
    c.save()
    c.globalAlpha *= opacity
    if (kind === 'label') {
      // Leave the central face unobstructed while the hook comes up.
      darken(H * 0.44, H, 0.82)
      const y = bottom + (1 - pop) * 54 + exit * 18
      const words = splitTitle(title, portrait ? 7 : 11)
      if (words.length === 2) {
        shadow(() => bold(words[0], cx, y - 111, 99, paper, span - 40))
        plate(words[1], cx, y + 15, 107, span, -0.026)
      } else plate(words[0], cx, y, 92, span, -0.029)
    } else if (kind === 'metric') {
      const match = calendarNumber(title)
      if (match) {
        panel(paper)
        const w = Math.min(716, span * 0.82),
          h = portrait ? 755 : 622
        transform(
          cx,
          cy - (portrait ? 69 : 38) + 68 * (1 - pop),
          -0.055 + 0.035 * frac,
          0.94 + 0.06 * pop,
          () => {
            shadow(() => box(-w / 2, -h / 2, w, h, ink, 33))
            box(-w / 2 + 10, -h / 2 + 10, w - 20, h - 20, '#fffef9', 24)
            box(-w / 2 + 10, -h / 2 + 10, w - 20, 117, yellow, 22)
            box(-w / 2 + 10, -h / 2 + 88, w - 20, 46, yellow)
            for (let i = -1; i <= 1; i += 2) box(i * w * 0.32 - 17, -h / 2 - 27, 34, 99, ink, 14)
            mono('DAY', 0, -h / 2 + 76, 41, ink, 250, 'center')
            const number = +match[1],
              value =
                number > 0 && Number.isInteger(number) && number < 100
                  ? Math.max(1, Math.round(number * ease(u, 0.015, 0.48)))
                  : match[1]
            const y = 37
            reveal(-w / 2 + 20, -h / 2 + 142, w - 40, h - 182, () => {
              bold(
                String(value).padStart(2, '0'),
                -20,
                y + 27,
                portrait ? 392 : 322,
                ink,
                w * 0.68,
                'center',
                'number'
              )
              bold(match[2], w * 0.348, y + 113, 63, ink, w * 0.2)
            })
            rule(-w / 2 + 46, h / 2 - 78, w / 2 - 46, h / 2 - 78, '#c8c5bc', 4)
            rule(-w / 2 + 46, h / 2 - 78, -w / 2 + 46 + (w - 92) * ease(u, 0.02, 0.54), h / 2 - 78, ink, 8)
          }
        )
      } else {
        darken(H * 0.37, H, 0.94)
        const y = bottom - 14
        transform(cx, y, 0, 0.78 + pop * 0.22, () => {
          shadow(() => bold(title, 0, 0, 176, yellow, span))
          box(-span * 0.38, 115, span * 0.76 * a, 7, yellow, 4)
        })
      }
    } else if (kind === 'chapter') {
      const n = chapterNumber(title)
      panel()
      if (portrait) {
        const x = framePad,
          y = H * 0.155,
          w = W - 2 * x,
          h = H * 0.369
        hole(x, y, w, h, 32)
        box(x, y, w, h, null, 32, '#ffffff30', 3)
      }
      const y = portrait ? H * 0.615 : H * 0.45
      const numberW = portrait ? 212 : 267,
        h = portrait ? 191 : 246
      const x = left + numberW / 2
      transform(x, y + (1 - pop) * 52, -0.038, pop, () => {
        box(-numberW / 2, -h / 2, numberW, h, yellow, 15)
        bold(n, 0, 2, h * 0.67, ink, numberW - 28, 'center', 'number')
      })
      const lineStart = left + numberW + 38,
        space = right - lineStart
      const parts = lines.length > 1 ? lines.slice(0, 2) : splitTitle(lines[0] || title, portrait ? 7 : 12)
      for (const [i, text] of parts.entries()) {
        const start = lines.length > 1 && i ? (m.timing?.[1] ?? 0.22) : 0.06 + i * 0.06
        const enter = ease(u, start, start + 0.25)
        const yy = y + (i + 0.5 - parts.length * 0.5) * (portrait ? 92 : 113)
        reveal(lineStart - 4, yy - 70, (space + 10) * enter, 140, () =>
          bold(
            text,
            lineStart + 22 * (1 - enter),
            yy,
            portrait ? 78 : 101,
            lines.length > 1 && i ? yellow : paper,
            space - 8,
            'left'
          )
        )
      }
      rule(left, y + h * 0.75, right, y + h * 0.75, '#ffffff36', 4)
      rule(left, y + h * 0.75, left + span * frac, y + h * 0.75, yellow, 5)
    } else if (kind === 'checklist') {
      panel()
      const stride = portrait ? 211 : 160,
        w = Math.min(span, 1080)
      const y = cy - (portrait ? 54 : 20) + (title ? 34 : 0)
      const x = cx - w / 2
      if (title)
        bold(
          title,
          x,
          y - (stride * (lines.length - 1)) / 2 - stride * 0.94,
          portrait ? 89 : 70,
          paper,
          w,
          'left'
        )
      for (const [i, str] of lines.entries()) {
        const tm = u - (m.timing?.[i] ?? i * 0.24),
          enter = spring(tm, 0, 0.4)
        const active = i === lines.length - 1
        transform(
          x + 52 * (1 - enter),
          y + stride * (i - (lines.length - 1) / 2),
          0,
          1,
          () => {
            box(0, -stride * 0.442, w, stride * 0.884, active ? yellow : paper, 19)
            circle(87, 0, portrait ? 49 : 43, ink)
            const p = ease(tm, 0.1, 0.32)
            c.lineCap = 'round'
            if (p > 0) {
              const q = Math.min(1, 3 * p)
              rule(66, -2, 66 + 14 * q, -2 + 16 * q, paper, 8)
              if (p > 1 / 3)
                rule(80, 14, 80 + 30 * (p - 1 / 3) * 1.5, 14 - 34 * (p - 1 / 3) * 1.5, paper, 8)
            }
            bold(str, 166, 2, portrait ? 67 : 61, ink, w - 206, 'left')
          },
          ease(tm, 0, 0.12)
        )
      }
    } else if (kind === 'flow') {
      panel(paper)
      const n = lines.length
      const yy = cy + (portrait ? 4 : 2)
      const black = ink
      const gap = portrait ? 235 : 318
      const w = Math.min(span * 0.9, portrait ? 755 : 360)
      const h = portrait ? 151 : 157
      const showHeader = title && normalized(lines.join('')) !== normalized(title)
      if (showHeader) {
        const y = portrait ? cy - (n - 1) * gap * 0.5 - 210 : cy - 232
        plate(title, cx, y, portrait ? 78 : 84, span, -0.034)
      }
      const position = (i) =>
        portrait
          ? [cx, yy + gap * (i - (n - 1) / 2)]
          : [cx + (i - (n - 1) / 2) * Math.min(467, (span - w) / Math.max(1, n - 1)), yy]
      for (const [i, str] of lines.entries()) {
        const tm = u - (m.timing?.[i] ?? i * 0.31)
        const enter = spring(tm, 0, 0.4),
          [x, y] = position(i)
        if (i) {
          const [px, py] = position(i - 1)
          const length = (portrait ? y - py - h : x - px - w) - 22
          const p = ease(tm, -0.18, 0.04)
          if (p > 0.2)
            transform(
              (px + x) / 2,
              (py + y) / 2,
              portrait ? Math.PI / 2 : 0,
              1,
              () => arrow(-length / 2, 0, length * p, black),
              p
            )
        }
        transform(
          x,
          y + 34 * (1 - enter),
          0,
          0.88 + 0.12 * enter,
          () => {
            const last = i === n - 1
            shadow(() => box(-w / 2, -h / 2, w, h, last ? yellow : ink, 22))
            bold(str, 0, 2, portrait ? 70 : 62, last ? ink : paper, w - 54)
          },
          ease(tm, 0, 0.11)
        )
      }
    } else if (kind === 'duo') {
      panel()
      const stride = portrait ? 324 : 218,
        w = Math.min(span, 1130),
        h = stride - (portrait ? 27 : 21)
      const y = cy + (portrait ? 4 : 15)
      bold(title, cx - w / 2, y - stride - 89, portrait ? 91 : 76, paper, w, 'left')
      for (const [i, str] of lines.slice(0, 2).entries()) {
        const tm = u - (m.timing?.[i] ?? i * 0.33),
          enter = spring(tm, 0, 0.4)
        const parts = str.split(/[：:]/u)
        const title = parts.length > 1 ? parts.shift() : '',
          note = parts.join(' ')
        transform(
          cx,
          y + (i - 0.5) * stride + (1 - enter) * 54,
          0,
          0.97 + 0.03 * enter,
          () => {
            const x = -w / 2
            box(x, -h / 2, w, h, i ? paper : yellow, 23)
            const mark = x + 111
            if (i) {
              circle(mark, 0, 58, ink)
              circle(mark + 7, -10, 25, paper)
              circle(mark + 21, 25, 8, yellow)
            } else {
              circle(mark, -29, 37, ink)
              box(mark - 62, 17, 124, 48, ink, 22)
            }
            const size = portrait ? 74 : 68
            bold(title || note, x + 222, title ? -h * 0.142 : 0, size, ink, w - 260, 'left')
            if (title) body(note, x + 222, h * 0.19, portrait ? 51 : 44, ink, w - 260, 'left')
          },
          ease(tm, 0, 0.12)
        )
      }
    } else if (kind === 'switch') {
      panel(paper)
      const text = lines[0] || title,
        w = Math.min(span * 0.955, 900),
        h = portrait ? 626 : 567
      const y = cy - (portrait ? 70 : 41)
      const on = !/(关掉|关闭|停用|禁用|退出|turn off)/iu.test(title + text)
      const delay = Math.min(0.63, d * 0.44)
      transform(cx, y + (1 - pop) * 62, 0, 0.93 + pop * 0.07, () => {
        shadow(() => box(-w / 2, -h / 2, w, h, '#fff', 32))
        box(-w / 2, -h / 2, w, h, null, 32, ink, 5)
        for (let j = 0; j < 3; j++) circle(-w / 2 + 48 + j * 33, -h / 2 + 47, 10, j === 0 ? ink : '#d9d9d5')
        rule(-w / 2, -h / 2 + 93, w / 2, -h / 2 + 93, ink, 4)
        bold(text, 0, -h * 0.12, portrait ? 103 : 89, ink, w - 94)
        const p = smooth(u, delay - 0.06, delay + 0.18)
        const x = on ? p : 1 - p
        box(-191, 55, 382, 178, '#dddddb', 89)
        transform(0, 0, 0, 1, () => box(-191, 55, 382, 178, ink, 89), x)
        circle(-102 + x * 204, 144, 71, x > 0.5 ? yellow : '#fff')
        const click = spring(u, delay - 0.17, 0.29)
        transform(
          43 + (1 - click) * 108,
          170 + (1 - click) * 102,
          -0.17,
          1 - 0.14 * Math.sin(Math.PI * p),
          () => {
            c.beginPath()
            c.moveTo(0, 0)
            c.lineTo(21, 115)
            c.lineTo(48, 80)
            c.lineTo(81, 121)
            c.lineTo(101, 105)
            c.lineTo(68, 64)
            c.lineTo(110, 56)
            c.closePath()
            c.fillStyle = ink
            c.strokeStyle = '#fff'
            c.lineWidth = 6
            c.lineJoin = 'round'
            c.stroke()
            c.fill()
          },
          1 - smooth(u, delay + 0.15, delay + 0.38)
        )
      })
    } else if (kind === 'stamp') {
      darken(H * 0.4, H, 0.93)
      const y = bottom - 30,
        w = Math.min(span * 0.94, 1030),
        h = portrait ? 290 : 254
      const delay = Math.min(0.46, d * 0.35),
        press = spring(u, delay, 0.26)
      transform(cx, y + (1 - pop) * 69, -0.045 + 0.01 * frac, 1 + 0.04 * (1 - press), () => {
        shadow(() => box(-w / 2, -h / 2, w, h, paper, 18))
        const main = lines[0] || title,
          mark = lines[1] || ''
        bold(main, 0, mark ? -21 : 0, portrait ? 97 : 85, ink, w - 76)
        const p = ease(u, delay - 0.05, delay + 0.1)
        if (lines.length && p > 0) rule(-w * 0.418, 8, w * (p * 0.836 - 0.418), 8 - p * 64, '#d84237', 15)
        if (mark) {
          transform(
            w * 0.218,
            h * 0.435,
            -0.062,
            1.42 - 0.42 * press,
            () => {
              const sw = Math.min(w * 0.6, measure(mark, 64) + 72)
              box(-sw / 2, -55, sw, 110, '#d84237', 6)
              bold(mark, 0, 3, 64, '#fff', sw - 39)
            },
            ease(u, delay, delay + 0.08)
          )
        } else if (p > 0) box(-w * 0.42, 69, w * 0.84 * p, 13, '#d84237', 3)
      })
    } else if (kind === 'steps') {
      panel()
      const count = lines.length
      const y = cy - (portrait ? 85 : 66),
        stride = portrait ? 201 : 168
      const cardW = Math.min(span, 1050)
      for (const [i, str] of lines.entries()) {
        const tm = u - (m.timing?.[i] ?? i * 0.17),
          enter = spring(tm, 0, 0.43),
          last = i === count - 1
        const yy = y + (i - (count - 1) / 2) * stride
        transform(
          cx + 68 * (1 - enter),
          yy,
          0,
          0.96 + 0.04 * enter,
          () => {
            const h = stride - 20,
              x = -cardW / 2
            box(x, -h / 2, cardW, h, last ? yellow : paper, 20)
            circle(x + 89, 0, 46, ink)
            mono(String(i + 1).padStart(2, '0'), x + 89, 1, 40, paper, 67, 'center')
            bold(str, x + 177, 0, portrait ? 74 : 69, ink, cardW - 215, 'left')
          },
          ease(tm, 0, 0.11)
        )
      }
    } else if (kind === 'compare') {
      panel()
      const y = cy - (portrait ? 48 : 23),
        stride = portrait ? 285 : 209
      const a = lines[0],
        b = lines[1] || title
      const w = Math.min(1050, span * 0.94),
        h = portrait ? 208 : 161
      for (const [i, text] of [a, b].entries()) {
        if (!text) continue
        const tm = u - (m.timing?.[i] ?? (i ? 0.125 : 0)),
          enter = spring(tm, 0, 0.38)
        transform(
          cx + (i ? 26 : -26),
          y + (i - 0.5) * stride + 62 * (1 - enter),
          i ? -0.035 : 0.015,
          0.94 + 0.06 * enter,
          () => {
            box(-w / 2, -h / 2, w, h, i ? yellow : '#323338', 18)
            bold(text, 0, 2, i ? 84 : 71, i ? ink : paper, w - 81)
          },
          ease(tm, 0, 0.14)
        )
      }
      transform(cx, y, Math.PI / 2, 1, () => arrow(-33, 0, 66, paper))
    } else if (kind === 'question') {
      panel()
      const y = cy - 43
      const key = /(凭什么|为什么|到底|怎么|什么|哪里|多少|如何|能不能)/u.exec(title)
      let words = two
      if (key && key.index + key[0].length < title.length - 1) {
        const j = key.index + key[0].length
        if (j >= 2 && j / title.length <= 0.74) words = [title.slice(0, j), title.slice(j)]
      }
      const gap = portrait ? 165 : 155,
        size = portrait ? 127 : 124
      const rr = Math.min(span * 0.126, 110)
      transform(cx, y - gap * 0.5 - rr - 96, -0.18 + 0.12 * pop, 0.67 + 0.33 * pop, () => {
        circle(0, 0, rr, yellow)
        bold('?', 0, 5, rr * 1.52, ink, rr * 1.24, 'center', 'number')
      })
      for (const [i, line] of words.entries()) {
        const enter = ease(u, 0.04 + i * 0.06, 0.28 + i * 0.07)
        const yy = y + (i - (words.length - 1) / 2) * gap + 42
        reveal(left - 10, yy - gap * 0.5, span + 20, gap, () =>
          bold(
            line.replace(/[?？]$/u, ''),
            cx,
            yy + (1 - enter) * gap,
            size,
            i === 0 ? yellow : paper,
            span
          )
        )
      }
    } else if (kind === 'quote') {
      panel(paper)
      const y = cy - (portrait ? 60 : 42)
      const size = portrait ? 103 : 107
      const offset = spread ? 71 : 0
      bold('“', left + 10, y - offset - 120, 232, ink, 195, 'left', 'serif')
      two.forEach((text, i) => {
        const enter = ease(u, 0.02 + 0.09 * i, 0.25 + 0.09 * i),
          yy = y + (i * 2 - 1) * offset
        if (i === two.length - 1)
          box(left - 12, yy + 10, Math.min(measure(text, size) + 42, span) * enter, 54, yellow, 3)
        reveal(left - 10, yy - 73, (span + 20) * enter, 154, () =>
          bold(text, left, yy, size, ink, span, 'left')
        )
      })
      rule(left, y + offset + 124, right, y + offset + 124, '#171718', 4)
      arrow(right - 104, y + offset + 177, 96, ink)
    } else if (kind === 'punch') {
      darken(0, H, 0.97)
      const y = portrait ? H * 0.62 : H * 0.55,
        gap = portrait ? 133 : 125
      two.forEach((text, i) => {
        const yy = y + (i - 0.5 * spread) * gap
        if (i === two.length - 1) plate(text, cx, yy + 32 * (1 - pop), 93, span, -0.023)
        else shadow(() => bold(text, cx, yy, 91, paper))
      })
    }
    c.restore()
  }
  if (showCaption) {
    source = cue.id
    const text = cue.text
    const key =
      m?.cue === cue.id && m.highlight && text.includes(m.highlight) ? m.highlight : keyPhrase(text)
    const { lines: phrase, rowHeight, size, maxWidth, x, y } = captionLayout(c, text, W, H, cue.x, cue.y)
    const y0 = y - (phrase.length - 1) * rowHeight
    const enter = ease(t, cue.start, cue.start + 0.092)
    c.save()
    c.globalAlpha *= 0.63 + 0.37 * enter
    phrase.forEach((line, i) => {
      caption(line, key, x, y0 + rowHeight * i, {
        size,
        width: maxWidth,
        accent: studio ? yellow : '#ffe79a',
        progress: enter,
        stroke: 1.7,
        panel: '#101115d9',
      })
    })
    c.restore()
  }
  c.restore()
}
