// Generate the README movie from the bundled project. These are the web
// inspector's real frame actions drawn in a fixed-size layout, not a recording.
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { stage, phaseAt } from '../public/stage.js'
import { sequence } from '../public/sequence.js'
import { studio } from '../lib/studio.js'
import { sample } from '../lib/options.js'
import { tools } from '../lib/paint.js'
import { ff, encode } from '../lib/media.js'
import { writeScore } from '../lib/score.js'
const temp = await mkdtemp(join(tmpdir(), 'cocut-preview-'))
const source = { ...(await sample()), extras: true }
const app = await studio({ root: temp, mediaRoot: temp, initial: source })
const job = app.active
await job.done
app.close()
if (job.error) throw Error(job.error)
const project = job.p,
  assets = await Promise.all(
    [...job.library.items.values()].map(async (item) => ({ ...item, image: await loadImage(item.thumb) }))
  )
const { analysis, edit } = project,
  tape = sequence(edit, analysis)
const motion = JSON.parse(await readFile('public/motion.json', 'utf8'))
const images = await Promise.all(
  analysis.thumbs.map((t) =>
    loadImage(join(project.dir, 'thumb-' + String(t.index + 1).padStart(3, '0') + '.jpg'))
  )
)
const W = 1536,
  H = 864,
  fps = 30,
  canvas = createCanvas(W, H),
  c = canvas.getContext('2d')
const { box, rule, label, circle } = tools(c)
const rect = (x, y, width, height) => ({ x, y, width, height, bottom: y + height })
const L = 76,
  w = W - L - 18
const rows = {
  ruler: rect(L, 576, w, 24),
  samples: rect(L, 604, w, 14),
  marks: rect(L, 622, w, 18),
  v2: rect(L, 644, w, 30),
  subs: rect(L, 678, w, 24),
  shots: rect(L, 706, w, 52),
  audio: rect(L, 762, w, 30),
  a2: rect(L, 796, w, 25),
  a3: rect(L, 825, w, 25),
}
const bank = [],
  crew = [rows.samples],
  ticks = []
const white = '#f0f0f2',
  muted = '#a3a3aa',
  panel = '#1b1b1e',
  line = '#2f2f32',
  accent = '#a8caff'
function text(s, x, y, size = 15, color = white, weight = 530, max = 500, align = 'left', face = 'sans') {
  label(s, x, y, size, color, { weight, align, max, face })
}
const stamp = (n) =>
  String(Math.floor(n / 60)).padStart(2, '0') + ':' + (n % 60).toFixed(2).padStart(5, '0')
function button(s, x, y, w, h, fill = '#2d3036', color = white) {
  box(x, y, w, h, fill, 6)
  text(s, x + w / 2, y + h / 2 + 1, 15, color, 630, w - 12, 'center')
}
function triangle(x, y, color, s = 10) {
  c.beginPath()
  c.moveTo(x - s * 0.6, y - s)
  c.lineTo(x + s, y)
  c.lineTo(x - s * 0.6, y + s)
  c.closePath()
  c.fillStyle = color
  c.fill()
}
function background() {
  box(0, 0, W, H, '#0a0a0c')
  box(0, 0, W, 49, panel)
  text('可剪 Cocut', 20, 25, 20, white, 700)
  text('⌄', 141, 22, 15, muted)
  text('山色初晓', W / 2, 25, 16, white, 540, 320, 'center')
  button('协作剪辑', 1292, 8, 107, 33, '#303033')
  button('导出  ↓', 1420, 8, 95, 33, white, '#1a1a1c')
  box(0, 51, 334, 476, panel)
  box(336, 51, W - 336, 476, panel)
  text('素材库', 18, 76, 16, white, 640)
  button('＋  导入', 239, 61, 78, 31)
  box(16, 106, 302, 39, '#27272a', 6)
  text('拖入视频、图片或音频', 167, 126, 14, muted, 450, 270, 'center')
  rows.assets = {}
  const items = [
    {
      id: 'main',
      name: '山色初晓',
      image: images[Math.floor(images.length * 0.65)],
      duration: analysis.meta.duration,
    },
    ...assets,
  ]
  for (const [i, item] of items.entries()) {
    const x = 16 + (i % 2) * 156,
      y = 161 + Math.floor(i / 2) * 119
    const tile = rect(x, y, 146, 82)
    if (!i) bank.push(tile)
    else rows.assets[item.id] = { ...item, rect: tile }
    c.save()
    c.beginPath()
    c.roundRect(x, y, 146, 82, 5)
    c.clip()
    c.drawImage(item.image, x, y, 146, 82)
    if (item.duration) {
      box(x + 89, y + 59, 53, 20, '#000a', 3)
      text(stamp(item.duration).slice(0, 5), x + 115, y + 69, 12, white, 560, 49, 'center', 'mono')
    }
    if (!i) {
      box(x + 4, y + 4, 41, 21, '#0a0a0da0', 4)
      text('主片', x + 11, y + 15, 12)
    }
    c.restore()
    text(item.name, x + 2, y + 99, 14, '#dbdbdf', 480, 143)
  }
  text('原片', 361, 70, 14, muted)
  button('成片', 414, 56, 57, 26)
  box(336, 86, W - 336, 396, '#09090b')
  const cx = 936
  box(cx - 6, 496, 4, 16, white)
  box(cx + 2, 496, 4, 16, white)
  c.save()
  c.translate(cx - 50, 504)
  c.scale(-1, 1)
  triangle(0, 0, white, 7)
  c.restore()
  triangle(cx + 50, 504, white, 7)
  text('⛶', 1490, 504, 18, muted)
  box(0, 529, W, H - 529, panel)
  text('时间线', 18, 552, 16, white, 650)
  rule(90, 542, 90, 562, line)
  button('暂停', 111, 538, 62, 29)
  rule(0, 574, W, 574, line)
  const names = ['采样', '剪点', 'V2  覆盖', '字幕', 'V1  主片', 'A1  原声', 'A2  配乐', 'A3  音效']
  for (const [i, name] of names.entries()) {
    const r = Object.values(rows)[i + 1]
    box(r.x, r.y, r.width, r.height, '#232326', 4)
    text(name, 14, r.y + r.height / 2, 13, '#b8bbc4')
  }
}

background()
const chrome = createCanvas(W, H)
chrome.getContext('2d').drawImage(canvas, 0, 0)
Object.assign(rows, { bank, crew })
let now = 0,
  lastTick = -1,
  maxCrew = 0
const draw = stage({
  ctx: c,
  tape,
  analysis,
  edit,
  images,
  motion,
  click: (freq) => {
    if (now - lastTick > 0.062) {
      ticks.push({ time: now, type: freq > 950 ? 'key' : 'tap', gain: 0.85 })
      lastTick = now
    }
  },
})
function render(pic, t) {
  c.drawImage(chrome, 0, 0)
  c.drawImage(pic, 584, 86, 704, 396)
  const p = t / edit.duration
  text(stamp(t), 356, 505, 14, white, 650, 92, 'left', 'mono')
  text('/  ' + stamp(edit.duration), 439, 505, 14, muted, 500, 106, 'left', 'mono')
  box(196, 550, 222, 4, '#52545c', 4)
  box(196, 550, 222 * p, 4, accent, 4)
  circle(196 + 222 * p, 552, 6, accent)
  text(phaseAt(p), 437, 552, 14, '#d4d4d6')
  const { active } = draw(p, rows, { width: W, height: H })
  maxCrew = Math.max(maxCrew, active)
  text(
    active + ' 个光标    ·    ' + tape.actions.length + ' 条操作',
    1511,
    552,
    14,
    muted,
    500,
    320,
    'right'
  )
}
await mkdir('docs', { recursive: true })
await mkdir('dev', { recursive: true })
try {
  const movie = join(project.dir, 'v1', 'cut.mp4')
  await encode([
    '-i',
    movie,
    '-vf',
    'fps=' + fps + ',scale=704:396',
    '-q:v',
    2,
    join(temp, 'scene-%04d.jpg'),
  ])
  const video = join(temp, 'silent.mp4')
  const child = spawn(
    ff,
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
      String(fps),
      '-i',
      '-',
      '-an',
      '-c:v',
      'libx264',
      '-crf',
      '16',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      'veryfast',
      video,
    ],
    { stdio: ['pipe', 'ignore', 'inherit'] }
  )
  for (let i = 0; i < Math.floor(edit.duration * fps); i++) {
    now = i / fps
    const pic = await loadImage(join(temp, 'scene-' + String(i + 1).padStart(4, '0') + '.jpg'))
    render(pic, now)
    if (i === (Number(process.env.COCUT_COVER_FRAME) || 304))
      await writeFile('docs/studio.jpg', canvas.toBuffer('image/jpeg', 94))
    if (!child.stdin.write(Buffer.from(canvas.data()))) await once(child.stdin, 'drain')
  }
  child.stdin.end()
  const [code] = await once(child, 'exit')
  if (code) throw Error('Preview encode failed')
  const sound = join(temp, 'clicks.wav')
  await writeScore(sound, edit.duration, ticks, { music: false })
  await encode([
    '-i',
    video,
    '-i',
    movie,
    '-i',
    sound,
    '-filter_complex',
    '[1:a]volume=0.86[voice];[voice][2:a]amix=inputs=2:duration=shortest:dropout_transition=0,volume=2[a]',
    '-map',
    '0:v',
    '-map',
    '[a]',
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    '160k',
    '-movflags',
    '+faststart',
    'dev/cocut-preview.mp4',
  ])
  await encode([
    '-i',
    video,
    '-vf',
    'fps=15,scale=880:-2:flags=lanczos,setpts=0.7*PTS,split[a][b];[a]palettegen=stats_mode=diff:max_colors=196[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
    '-loop',
    0,
    '-an',
    'docs/workbench.gif',
  ])
  console.log({ maxCrew, clicks: ticks.length, output: 'dev/cocut-preview.mp4' })
} finally {
  await rm(temp, { recursive: true, force: true })
}
