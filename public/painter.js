export const clamp = (x, min = 0, max = 1) => Math.min(max, Math.max(min, x))
export const mix = (a, b, x) => a + (b - a) * x
export const step = (t, a, b) => clamp((t - a) / (b - a))
export const ease = (t, a, b) => 1 - (1 - step(t, a, b)) ** 3
export const smooth = (t, a, b) => {
  const k = step(t, a, b)
  return k * k * (3 - 2 * k)
}
export const spring = (t, a = 0, d = 0.5) => {
  const p = step(t, a, a + d)
  return 1 - (1 - p) ** 4 * Math.cos(p * 7.4)
}
export const family = (type = 'sans') =>
  type === 'mono'
    ? '"Menlo", "DejaVu Sans Mono", monospace'
    : type === 'serif'
      ? '"Songti SC", "Noto Serif CJK SC", serif'
      : type === 'number'
        ? '"DIN Alternate", "Arial Black", "DejaVu Sans", sans-serif'
        : '"Helvetica Neue", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "WenQuanYi Zen Hei", "Arial", sans-serif'
export function tools(c, onText) {
  function box(x, y, w, h, color, r = 0, border, line = 1) {
    if (w <= 0 || h <= 0) return
    c.beginPath()
    c.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2))
    if (color) {
      c.fillStyle = color
      c.fill()
    }
    if (border) {
      c.strokeStyle = border
      c.lineWidth = line
      c.stroke()
    }
  }
  function rule(x, y, x2, y2, color, w = 2) {
    c.beginPath()
    c.moveTo(x, y)
    c.lineTo(x2, y2)
    c.lineWidth = w
    c.strokeStyle = color
    c.stroke()
  }
  function circle(x, y, r, color, stroke, w = 1) {
    if (r <= 0) return
    c.beginPath()
    c.arc(x, y, r, 0, Math.PI * 2)
    if (color) {
      c.fillStyle = color
      c.fill()
    }
    if (stroke) {
      c.lineWidth = w
      c.strokeStyle = stroke
      c.stroke()
    }
  }
  function label(str, x, y, size, color, opts = {}) {
    const {
      align = 'center',
      weight = 700,
      max = Infinity,
      face = 'sans',
      stroke = 0,
      strokeColor = color,
    } = opts
    str = String(str)
    c.save()
    c.textAlign = align
    c.textBaseline = 'middle'
    c.lineJoin = 'round'
    c.font = weight + ' ' + size + 'px ' + family(face)
    const width = c.measureText(str).width
    if (width > max) {
      size *= max / width
      c.font = weight + ' ' + size + 'px ' + family(face)
    }
    if (stroke > 0) {
      c.strokeStyle = strokeColor
      c.lineWidth = stroke
      c.strokeText(str, x, y)
    }
    c.fillStyle = color
    c.fillText(str, x, y)
    // Only the editor requests hit regions, once at the start of a drag.
    // Include the current rotation, translation and animated scale.
    if (onText && c.globalAlpha > 0.05 && str.trim()) {
      const len = Math.min(width, max)
      const left = x - (align === 'left' ? 0 : align === 'right' ? len : len / 2)
      const { a, b, c: skew, d, e, f } = c.getTransform()
      const cx = left + len / 2,
        h = size * 1.12
      const w0 = Math.abs(a * len) + Math.abs(skew * h)
      const h0 = Math.abs(b * len) + Math.abs(d * h)
      onText(
        a * cx + skew * y + e - w0 / 2,
        b * cx + d * y + f - h0 / 2,
        w0,
        h0,
        str,
        size * Math.hypot(skew, d)
      )
    }
    c.restore()
    return Math.min(width, max)
  }
  function transform(x, y, r, scale, fn, alpha = 1) {
    if (alpha <= 0 || scale < 0.0001) return
    c.save()
    c.globalAlpha *= clamp(alpha)
    c.translate(x, y)
    c.rotate(r)
    c.scale(scale, scale)
    fn()
    c.restore()
  }
  function reveal(x, y, w, h, fn, r = 0) {
    if (w < 1 || h < 1) return
    c.save()
    c.beginPath()
    c.roundRect(x, y, w, h, r)
    c.clip()
    fn()
    c.restore()
  }
  function hole(x, y, w, h, r = 0) {
    c.save()
    c.globalCompositeOperation = 'destination-out'
    box(x, y, w, h, '#fff', r)
    c.restore()
  }
  function caption(
    text,
    keyword,
    x,
    y,
    {
      size = 56,
      width = 900,
      accent = '#ffd458',
      color = '#fff',
      panel = '#090b0fd4',
      progress = 1,
      stroke = 1.8,
    } = {}
  ) {
    if (!text) return
    const idx = keyword ? text.indexOf(keyword) : -1
    const parts = idx < 0 ? [text] : [text.slice(0, idx), keyword, text.slice(idx + keyword.length)]
    c.save()
    c.font = '700 ' + size + 'px ' + family()
    const measure = () => parts.map((s) => c.measureText(s).width),
      sum = (a) => a.reduce((x, y) => x + y, 0)
    size *= Math.min(1, width / sum(measure()))
    c.font = '700 ' + size + 'px ' + family()
    const lengths = measure(),
      len = sum(lengths)
    let pos = x - len / 2
    y += 10 * (1 - progress)
    if (panel) box(pos - size * 0.4, y - size * 0.81, len + size * 0.8, size * 1.52, panel, size * 0.22)
    for (const [i, s] of parts.entries()) {
      label(s, pos, y, size, i === 1 ? accent : color, { align: 'left', stroke })
      pos += lengths[i]
    }
    c.restore()
  }
  return { box, rule, circle, label, transform, reveal, hole, caption }
}
