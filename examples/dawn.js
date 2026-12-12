// Edit the palette or title, then run node examples/dawn.js again.
// The studio follows the resulting MP4, never executes this file on its own.
import { createCanvas } from '@napi-rs/canvas'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { rename, mkdir } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ff } from '../lib/media.js'
import { tools, clamp, mix, ease, smooth } from '../lib/paint.js'
const sunrise = '#fff0b9',
  white = '#fff6e1',
  ink = '#131d35'
const title = '晨光初映'
const path = fileURLToPath(import.meta.url)

export function drawDawn(c, t) {
  const { circle, rule, label, transform, reveal } = tools(c)
  const W = 1280,
    H = 720,
    p = t / 3.25
  const sky = c.createLinearGradient(0, 0, 0, H)
  sky.addColorStop(0, '#101c42')
  sky.addColorStop(0.55, '#876693')
  sky.addColorStop(1, '#ffb469')
  c.fillStyle = sky
  c.fillRect(0, 0, W, H)
  for (let i = 1; i < 330; i++)
    circle(
      ((Math.sin(i * 99) + 1) * 1347 + i * 31) % W,
      (i * i * 19.87) % 490,
      0.45 + (i % 8) / 15,
      '#ebe0d7' + (75 + (i % 78)).toString(16)
    )
  const x = 835 + 89 * p,
    y = 472 - 202 * ease(t, 0, 2.9)
  const g = c.createRadialGradient(x, y, 25, x, y, 390)
  g.addColorStop(0, '#ffc889aa')
  g.addColorStop(0.25, '#ffad8264')
  g.addColorStop(1, '#fe969500')
  c.fillStyle = g
  c.fillRect(0, 0, W, H)
  for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * Math.PI * 2,
      r = 166 + (i % 4 === 0 ? 16 : 4)
    const f = smooth(t, 0.19 + i * 0.014, 0.38 + i * 0.014)
    rule(
      x + 157 * Math.cos(a),
      y + 157 * Math.sin(a),
      x + (157 + (r - 157) * f) * Math.cos(a),
      y + (157 + (r - 157) * f) * Math.sin(a),
      '#ffe1b964',
      1.5
    )
  }
  circle(x, y, 117, sunrise)
  for (let i = 0; i < 15; i++) {
    const cx = x + Math.sin(t * 0.6 + i) * 18
    rule(cx - 75 - i * 4, y + 3 + i * 6, cx + 139 - i * 1.1, y + 3 + i * 6, '#45527666', 1.7)
  }
  function ridge(base, n, fill) {
    c.beginPath()
    c.moveTo(0, H)
    for (let i = 0; i <= W + 3; i += 2) {
      const u = i - 60 * p * n + 38 * n
      const v =
        base +
        41 * Math.sin(u * 0.008 + n) +
        36 * Math.sin(u * 0.0045 * n + 0.82) +
        12 * Math.sin(u * 0.027 + 3 * n) +
        4 * Math.cos(u * 0.073 * n) +
        3 * Math.sin(u * 0.166 * n)
      c.lineTo(i, v)
    }
    c.lineTo(W, H)
    c.closePath()
    c.fillStyle = fill
    c.fill()
  }
  ;['#d79486', '#9b7087', '#575174', '#303858', ink].forEach((color, i) =>
    ridge(436 + i * 52, 1 + i * 0.31, color)
  )
  c.save()
  c.globalAlpha = clamp(1 - p * 0.12)
  label('FIELD NOTES     /     01', 74, 68, 20, white, { face: 'mono', weight: 600, align: 'left' })
  label('05:12   AM', 1207, 68, 20, white, { face: 'mono', align: 'right' })
  rule(74, 106, 74 + 1133 * ease(t, 0, 0.74), 106, '#fff2dc70', 1.2)
  c.restore()
  const appear = ease(t, 0, 0.63)
  reveal(70, 136, 700, 136, () =>
    label('Daybreak', 69, 213 + 130 * (1 - appear), 112, white, { align: 'left', stroke: 1.5 })
  )
  for (const [i, ch] of [...title].entries()) {
    const f = ease(t, 0.16 + i * 0.057, 0.59 + i * 0.057)
    transform(96 + i * 57, 323 + 28 * (1 - f), 0, 1, () => label(ch, 0, 0, 38, white, { weight: 500 }), f)
  }
  const len = ease(t, 0.35, 1.4)
  rule(325, 321, 325 + 195 * len, 321, sunrise, 2)
  circle(326 + 195 * len, 321, 5 * len, sunrise)
  for (let i = 0; i < 4; i++) {
    const x = 697 + 34 * i + 37 * t,
      y = 189 + 19 * Math.sin(i * 4) - 11 * t,
      flap = 11 * Math.sin(t * 5 + i)
    c.strokeStyle = ink
    c.lineWidth = 2.6
    c.beginPath()
    c.moveTo(x - 13, y + flap)
    c.quadraticCurveTo(x - 7, y - 4, x, y + 2)
    c.quadraticCurveTo(x + 8, y - 4, x + 13, y + flap)
    c.stroke()
  }
}
export async function renderDawn(output = resolve(dirname(path), 'dawn.mp4'), progress = () => {}) {
  await mkdir(dirname(output), { recursive: true })
  const temp = output + '.' + process.pid + '.mp4'
  const canvas = createCanvas(1280, 720),
    c = canvas.getContext('2d')
  const proc = spawn(
    ff,
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-video_size',
      '1280x720',
      '-framerate',
      '24',
      '-i',
      'pipe:0',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      'fast',
      '-crf',
      '16',
      '-movflags',
      '+faststart',
      temp,
    ],
    { stdio: ['pipe', 'ignore', 'inherit'] }
  )
  const done = once(proc, 'close')
  try {
    for (let i = 0; i < 78; i++) {
      drawDawn(c, i / 24)
      if (!proc.stdin.write(Buffer.from(canvas.data()))) await once(proc.stdin, 'drain')
      if (i % 9 === 0) await progress(Math.round((100 * i) / 78))
    }
    proc.stdin.end()
    if ((await done)[0] !== 0) throw Error('Dawn export failed')
    await rename(temp, output)
  } finally {
    if (proc.exitCode === null) proc.kill()
  }
}
if (resolve(process.argv[1] || '.') === path) await renderDawn()
