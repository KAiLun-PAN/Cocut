// Original procedural landscape, music and cue sheet. No network or stock assets.
import { createCanvas } from '@napi-rs/canvas'
import { mkdirSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import installer from '@ffmpeg-installer/ffmpeg'
const W = 1280,
  H = 720,
  F = 24,
  R = 48000,
  length = 24
const canvas = createCanvas(W, H),
  c = canvas.getContext('2d')
let seed = 1942
function rand() {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
  return seed / 4294967296
}
const stars = Array.from({ length: 810 }, () => [rand() * W, rand() * H, rand() * 1.4, rand()])
const hash = (x) => {
  const a = Math.sin(x * 512.29) * 43758.5453
  return a - Math.floor(a)
}
function noise(x) {
  let p = Math.floor(x),
    f = x - p
  return hash(p) * (1 - f) + hash(p + 1) * f
}
const shots = [
  [0.65, 3.1, '天亮之前，山是什么颜色？', [246.94, 369.99, 554.37]],
  [4.35, 6.6, '先看最远的那一层。', [220, 329.63, 493.88]],
  [7.65, 9.9, '先看最远的那一层。', [220, 329.63, 493.88]],
  [11.25, 13.9, '光穿过薄雾，山脊变成了蓝色。', [196, 293.66, 440]],
  [15.35, 18.25, '再看近处，树还是黑的。', [164.81, 246.94, 392]],
  [19.8, 23.25, '等第一束光，越过山顶。', [196, 293.66, 369.99, 493.88]],
]
const palettes = [
  ['#091330', '#435290', '#ee9475', '#726397', '#151c38', '#080f23'],
  ['#172240', '#98689a', '#ff9776', '#905d83', '#361b38', '#140e22'],
  ['#16264b', '#7369a2', '#ffad88', '#796b9c', '#303055', '#0c1729'],
  ['#112954', '#5e82b8', '#f5bbad', '#7185b1', '#193858', '#061833'],
  ['#282040', '#ca6473', '#ffb678', '#944852', '#3e2139', '#100f22'],
  ['#893e66', '#f47c57', '#ffdc97', '#e57a51', '#7f3043', '#2d1932'],
]
function mix(a, b, t) {
  return (
    '#' +
    [1, 3, 5]
      .map((i) =>
        Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t)
          .toString(16)
          .padStart(2, '0')
      )
      .join('')
  )
}
function frame(t) {
  const n = shots.findIndex(([, b], i) => t <= b + 0.48 || i === 5),
    [start, end] = shots[n],
    f = (t - start) / (end - start)
  const p = palettes[n],
    sky = c.createLinearGradient(0, 0, 0, 500)
  sky.addColorStop(0, p[0])
  sky.addColorStop(0.66, p[1])
  sky.addColorStop(1, p[2])
  c.fillStyle = sky
  c.fillRect(0, 0, W, H)
  c.fillStyle = '#fff'
  for (const [x, y, r, a] of stars) {
    if (y > 370) continue
    c.globalAlpha = Math.max(0, 1 - y / 370) * a * (1 - n / 6)
    c.fillRect((x + t * 0.8) % W, y, r, r)
  }
  c.globalAlpha = 1
  const x = [898, 412, 873, 870, 480, 690][n] + f * 12,
    y = [210, 295, 246, 200, 290, 387][n] - f * (n === 5 ? 104 : 24),
    r = [72, 109, 86, 62, 125, 123][n]
  const glow = c.createRadialGradient(x, y, 0, x, y, r * 3.9)
  glow.addColorStop(0, '#ffe0b88c')
  glow.addColorStop(0.42, '#ffb76c32')
  glow.addColorStop(1, '#ffc39500')
  c.fillStyle = glow
  c.fillRect(0, 0, W, H)
  c.beginPath()
  c.arc(x, y, r, 0, Math.PI * 2)
  c.fillStyle = n < 3 ? '#fff3e0' : '#ffefc2'
  c.fill()
  for (let j = 0; j < 34; j++) {
    const k = j + 13 * n
    const u = hash(k) * 1800 - 340 + f * 19
    const v = hash(k + 233) * 235 + 150
    c.fillStyle = '#ffe8c920'
    c.beginPath()
    c.ellipse(u, v, 30 + hash(k * 4) * 131, 0.6 + hash(k + 8) * 2, -0.026, 0, Math.PI * 2)
    c.fill()
  }
  for (let i = 0; i < 8; i++) {
    const off = 350 * n + i * 891 + (1 + i * i * 0.1) * f * 15,
      pts = []
    for (let a = 0; a <= W + 2; a += 2) {
      const u = a + off
      let m = 0
      for (let j = 0; j < 8; j++) m += ((noise((u * 2 ** j) / 300) - 0.5) * 156) / 1.75 ** j
      const v = 342 + i * 47 + m + Math.cos(a / 232 + i * 1.31 + n) * 58 + (n === 4 ? -55 : 0)
      pts.push([a, v])
    }
    c.beginPath()
    c.moveTo(0, H)
    for (const a of pts) c.lineTo(...a)
    c.lineTo(W, H)
    c.closePath()
    const color = i === 7 ? p[5] : mix(p[3], p[4], (i / 6) ** 1.35)
    let g = c.createLinearGradient(0, 312 + i * 47, 0, 490 + i * 47)
    g.addColorStop(0, color)
    g.addColorStop(1, i < 6 ? mix(p[2], color, 0.54) : color)
    c.fillStyle = g
    c.fill()
    if (i >= 5) {
      c.fillStyle = color
      c.beginPath()
      for (const [a, b] of pts) {
        const k = Math.floor((a + off) / 4)
        if (hash(k) < 0.53) continue
        let h = (i === 7 && n === 4 ? 210 : 6 + (i - 5) * 18) * (0.2 + hash(k + 1000))
        for (let j = 0; j < 3; j++) {
          let w = h * (0.065 + 0.024 * j)
          let v = b - h + j * h * 0.225
          c.moveTo(a, v)
          c.lineTo(a - w, v + h * 0.57)
          c.lineTo(a + w, v + h * 0.57)
          c.closePath()
        }
      }
      c.fill()
    }
  }
  for (let j = 0; j < 6; j++) {
    const bx = (n % 2 ? 785 : 290) + j * 32 + f * 100,
      by = 235 + Math.sin(j * 10) * 25 - f * 25,
      wing = Math.sin(t * 5 + j) * 5
    c.strokeStyle = '#161931'
    c.lineWidth = 1.6
    c.beginPath()
    c.moveTo(bx - 9, by - wing)
    c.quadraticCurveTo(bx - 4, by - 2, bx, by + 2)
    c.quadraticCurveTo(bx + 4, by - 2, bx + 9, by - wing)
    c.stroke()
  }
  c.fillStyle = '#ffffffeb'
  c.font = 'bold 18px Helvetica, sans-serif'
  c.fillText('F I E L D    N O T E S     /     0 1', 62, 69)
  c.font = '16px Menlo, monospace'
  c.fillText('05:' + String(12 + n * 4).padStart(2, '0') + '  AM', W - 148, 69)
  if (n === 0) {
    c.font = 'bold 90px Helvetica, sans-serif'
    c.fillText('First Light', 56, 200)
    c.font = '24px Heiti SC, sans-serif'
    c.fillText('山  色  初  晓', 62, 253)
  }
}
const audio = Buffer.alloc(length * R * 2)
for (const [a, b, , notes] of shots)
  for (let i = Math.floor(a * R); i < b * R; i++) {
    const t = i / R - a,
      L = b - a,
      tau = Math.PI * 2
    let s = 0
    notes.forEach((freq, k) => {
      let u = t - k * 0.205
      if (u > 0)
        s +=
          Math.min(1, u * 60) *
          Math.exp(-1.2 * u) *
          (0.74 * Math.sin(tau * freq * u) +
            0.22 * Math.sin(tau * freq * 2.002 * u) +
            0.07 * Math.sin(tau * freq * 3 * u))
    })
    s += 0.38 * Math.sin((t * tau * notes[0]) / 2) * Math.min(1, t * 7)
    audio.writeInt16LE(Math.round(6250 * s * Math.min(1, (L - t) * 3.3)), i * 2)
  }
mkdirSync('dev', { recursive: true })
writeFileSync('dev/score.pcm', audio)
function stamp(t) {
  return new Date(t * 1000).toISOString().slice(11, 23).replace('.', ',')
}
writeFileSync(
  'examples/first-light.srt',
  shots.map(([a, b, txt], i) => [i + 1, stamp(a) + ' --> ' + stamp(b), txt].join('\n')).join('\n\n') + '\n'
)
const proc = spawn(
  process.env.FFMPEG_PATH || installer.path,
  [
    '-loglevel',
    'error',
    '-y',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgba',
    '-s',
    W + 'x' + H,
    '-r',
    String(F),
    '-i',
    '-',
    '-f',
    's16le',
    '-ar',
    String(R),
    '-ac',
    '1',
    '-i',
    'dev/score.pcm',
    '-i',
    'scripts/narration.flac',
    '-filter_complex',
    '[1:a]volume=0.26[bed];[bed][2:a]amix=inputs=2:duration=first:dropout_transition=0,volume=2[a]',
    '-map',
    '0:v',
    '-map',
    '[a]',
    '-pix_fmt',
    'yuv420p',
    '-c:v',
    'libx264',
    '-preset',
    'fast',
    '-crf',
    '19',
    '-c:a',
    'aac',
    '-b:a',
    '160k',
    '-movflags',
    '+faststart',
    'examples/first-light.mp4',
  ],
  { stdio: ['pipe', 'ignore', 'inherit'] }
)
for (let i = 0; i < F * length; i++) {
  frame(i / F)
  if (!proc.stdin.write(canvas.data())) await once(proc.stdin, 'drain')
}
proc.stdin.end()
const [code] = await once(proc, 'exit')
process.exitCode = code
