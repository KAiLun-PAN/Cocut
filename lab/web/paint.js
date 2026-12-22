export function textBounds(ctx, c, w, h) {
  const size = c.type === 'title' ? 52 : 32
  const x = w * (c.x ?? 0.5),
    y = h * (c.y ?? 0.78),
    text = c.text ?? c.name
  ctx.save()
  ctx.font = 'bold ' + size + 'px "PingFang SC", sans-serif'
  const width = ctx.measureText(text).width
  const scale = Math.min(c.scale ?? 0.9, (w * 0.91) / (width + 28))
  ctx.restore()
  const bw = (width + 30) * scale,
    bh = size * 1.44 * scale
  return { text, scale, size, x, y, width: bw, height: bh, left: x - bw / 2, top: y - bh / 2 }
}
export function textLayer(ctx, c, w, h) {
  const { x, y, text, size, width: bw, scale } = textBounds(ctx, c, w, h)
  const width = bw / scale - 30
  ctx.save()
  ctx.translate(x, y)
  ctx.font = 'bold ' + size + 'px "PingFang SC", sans-serif'
  ctx.scale(scale, scale)
  ctx.globalAlpha = c.opacity ?? 1
  ctx.fillStyle = 'rgba(9,10,16,.82)'
  ctx.beginPath()
  ctx.roundRect(-width / 2 - 15, -size * 0.72, width + 30, size * 1.44, 12)
  ctx.fill()
  ctx.fillStyle = c.color ?? '#ffffff'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, 0, 0)
  ctx.restore()
}
export const visible = (p) =>
  p.tracks
    .filter((t) => !t.hidden)
    .reverse()
    .flatMap((t) => p.clips.filter((c) => c.track === t.id))
