// Northwest cursor. Only the wordmark and app icon rotate it to point right.
// (0, 0) is the click point. The 11.6-unit concave arc is tangent to both
// wing tips. Keep the small outer corners and the two straight edges intact.
export const markPath =
  'M-.458 .225 A.8 .8 0 0 1 .635 -.727 L15.609 5.905 A1 1 0 0 1 15.4 7.8 A11.6 11.6 0 0 0 6.3 16.9 A1 1 0 0 1 4.358 16.98 Z'

export function paintMark(c, path, x, y, scale, color, outline = false) {
  c.save()
  c.translate(x, y)
  c.scale(scale, scale)
  c.fillStyle = color
  c.fill(path)
  if (outline) {
    c.lineJoin = 'round'
    c.lineWidth = 1.5
    c.strokeStyle = '#fff'
    c.stroke(path)
  }
  c.restore()
}
