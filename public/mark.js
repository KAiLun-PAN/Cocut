// Screen Swarm's MIT-licensed pointer. The origin is the tip, including
// when pressed. See NOTICE.md and third_party/Screen-Swarm.LICENSE.
export const markPath = 'M0 0 L1 20 L6 15 L10.5 24 L14.5 22 L10 13 L18.5 11 Z'

export function paintMark(c, path, x, y, height, color, outline = false) {
  c.save()
  c.translate(x, y)
  c.scale(height / 24, height / 24)
  c.fillStyle = color
  c.fill(path)
  if (outline) {
    c.lineJoin = 'round'
    c.lineWidth = 1.25
    c.strokeStyle = '#fff'
    c.stroke(path)
  }
  c.restore()
}
