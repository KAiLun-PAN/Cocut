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
import { createProject, publish } from '../lib/project.js'
import { sample } from '../lib/options.js'
import { tools } from '../lib/paint.js'
import { ff, encode } from '../lib/media.js'
import { writeScore } from '../lib/score.js'
const temp = await mkdtemp(join(tmpdir(), 'cocut-preview-'))
const source = await sample(),
  project = await createProject({ ...source, dir: temp })
await publish(project, source.options)
const { analysis, edit } = project,
  tape = sequence(edit, analysis)
const motion = JSON.parse(await readFile('public/motion.json', 'utf8'))
const images = await Promise.all(
  analysis.thumbs.map((t) =>
    loadImage(join(temp, 'thumb-' + String(t.index + 1).padStart(3, '0') + '.jpg'))
  )
)
const W = 1536,
  H = 864,
  fps = 30,
  canvas = createCanvas(W, H),
  c = canvas.getContext('2d')
const { box, rule, label, circle } = tools(c)
const rect = (x, y, width, height) => ({ x, y, width, height })
const L = 94,
  w = W - L - 20
const rows = {
  ruler: rect(L, 542, w, 21),
  samples: rect(L, 571, w, 30),
  marks: rect(L, 608, w, 27),
  subs: rect(L, 642, w, 32),
  shots: rect(L, 680, w, 82),
  audio: rect(L, 768, w, 77),
}
const bank = [],
  crew = [],
  ticks = []
const white = '#f3f4f6',
  muted = '#a4a7b1',
  panel = '#1c1d20',
  line = '#383b41',
  accent = '#8dddff'
const colors = ['#76baff', '#56e0ba', '#ff8aae', '#c4a2ff', '#8ccffc']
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
  box(0, 0, W, H, '#111215')
  box(0, 0, W, 49, '#191a1d')
  c.save()
  c.translate(20, 10)
  c.scale(0.87, 0.87)
  for (let i = 0; i < 2; i++) {
    c.beginPath()
    c.moveTo(3, 4)
    c.lineTo(22, 4)
    c.lineTo(17, 10)
    c.lineTo(9, 10)
    c.lineTo(9, 21)
    c.lineTo(3, 28)
    c.closePath()
    c.fillStyle = white
    c.fill()
    c.translate(36, 36)
    c.rotate(Math.PI)
  }
  triangle(17, 18, white, 6)
  c.restore()
  text('可剪  Cocut', 61, 25, 22, white, 750)
  rule(208, 12, 208, 36, line)
  text('山色初晓 · First Light', 236, 25, 16, '#d5d6dd')
  circle(1226, 24, 3.4, muted)
  text('本地', 1237, 25, 14, muted)
  button('＋  导入素材', 1312, 8, 114, 33)
  button('导出  ↓', 1444, 8, 72, 33, accent, '#142536')
  box(5, 54, 371, 436, panel, 6)
  box(381, 54, 751, 436, '#131417', 5)
  box(1137, 54, 394, 436, panel, 6)
  text('素材库', 24, 79, 16, white, 670)
  text('示例项目', 280, 79, 14, muted)
  rule(6, 99, 376, 99, line)
  text('00:24.00     /     1280 × 720', 23, 122, 13, muted, 500, 317, 'left', 'mono')
  for (let i = 0; i < 6; i++) {
    const x = 22 + (i % 3) * 114,
      y = 143 + Math.floor(i / 3) * 72,
      index = Math.min(images.length - 1, Math.floor(((i + 0.35) * images.length) / 6))
    const thumb = images[index]
    bank.push(rect(x, y, 108, 64))
    c.save()
    c.beginPath()
    c.roundRect(x, y, 108, 64, 5)
    c.clip()
    c.drawImage(thumb, x, y, 108, 64)
    box(x + 58, y + 43, 49, 19, '#0008', 3)
    text(stamp(analysis.thumbs[index].time).slice(0, 5), x + 62, y + 52, 12, white, 550, 49, 'left', 'mono')
    c.restore()
  }
  text('剪辑设置', 24, 304, 15, muted)
  rule(24, 319, 354, 319, line)
  for (const [i, name] of ['剪辑方式', '停顿处理'].entries()) {
    text(name, 24, 345 + i * 41, 15, '#cfd2d8')
    button(i ? '自然   ⌄' : '口播精剪   ⌄', 230, 327 + i * 41, 123, 33)
  }
  for (let i = 0; i < 2; i++) {
    text(i ? '字幕压入画面' : '去除连续同句', 24, 425 + i * 36, 15, '#cfd2d8')
    box(317, 416 + i * 36, 36, 20, accent, 14)
    circle(343, 426 + i * 36, 7, '#142536')
  }
  text('原片', 404, 78, 15, muted)
  button('成片', 459, 63, 59, 29)
  text('24.0s   →   15.8s', 544, 78, 14, muted)
  text('720p   ·   24 fps', 989, 78, 14, muted)
  box(381, 99, 751, 346, '#090a0e')
  text('◀', 703, 468, 17, white)
  box(746, 460, 4, 16, white)
  box(754, 460, 4, 16, white)
  triangle(800, 468, white, 9)
  for (let i = 0; i < 5; i++) box(1043 + 5 * i, 468 - 2 * i, 3, 4 * i + 2, muted, 1)
  text('⛶', 1095, 467, 18)
  for (const [i, name] of ['协作动态', '剪点', '字幕'].entries())
    text(name, 1160 + i * 98, 79, 16, i ? muted : white, 620)
  rule(1137, 100, 1530, 100, line)
  rule(1160, 99, 1228, 99, accent, 2)
  circle(1163, 126, 4, accent)
  text('剪辑回放  ·  按操作重排', 1179, 127, 15)
  for (const [i, name] of ['镜头', '音频', '叙事', '字幕', '主剪'].entries()) {
    const y = 168 + 32 * i
    c.save()
    c.translate(1166, y)
    c.rotate(-0.65)
    triangle(0, 0, colors[i], 7)
    c.restore()
    text(name, 1187, y, 15)
    crew.push(rect(1170, y - 12, 318, 24))
  }
  rule(1159, 316, 1507, 316, line)
  text('执行记录', 1159, 342, 15, muted)
  box(5, 495, W - 10, H - 500, panel, 5)
  text('时间线', 22, 517, 16, white, 650)
  button('v1   ⌄', 91, 502, 64, 29)
  button('协作剪辑', 180, 502, 108, 29, '#2c3b44', accent)
  text('Ⅱ', 319, 518, 13)
  rule(5, 540, W - 5, 540, line)
  for (const [i, name] of ['采样', '剪点', '字幕', '画面', '音频'].entries()) {
    const r = Object.values(rows)[i + 1]
    box(r.x, r.y, r.width, r.height, '#212328', 4)
    text(name, 33, r.y + r.height / 2, 14, '#b8bbc4')
    box(19, r.y + r.height / 2 - 4, 6, 8, ['#8591a4', accent, '#c4a2ff', '#76baff', '#56c8dc'][i], 1)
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
const events = project.events.filter((e) =>
  ['cue', 'sample', 'cut', 'splice', 'place', 'verify', 'verified'].includes(e.action)
)
function render(pic, t) {
  c.drawImage(chrome, 0, 0)
  c.drawImage(pic, 448, 99, 616, 346)
  const p = t / edit.duration
  text(stamp(t), 402, 468, 14, white, 650, 92, 'left', 'mono')
  text('/  ' + stamp(edit.duration), 489, 468, 14, muted, 500, 106, 'left', 'mono')
  const n = Math.floor((events.length - 1) * p)
  const latest = events.slice(0, n + 1)
  for (const [i, role] of ['vision', 'sound', 'story', 'captions', 'master'].entries()) {
    const event = latest.findLast((e) => e.role === role)
    text(event?.label || '等待中', 1502, 168 + 32 * i, 14, event ? colors[i] : muted, 550, 248, 'right')
  }
  text('#' + String(events[n].seq).padStart(3, '0'), 1506, 342, 13, muted, 600, 110, 'right', 'mono')
  for (let i = 0; i < 4; i++) {
    const e = events[n - i]
    if (!e) continue
    const y = 377 + i * 29
    circle(1164, y, 2.2, muted)
    text(e.label, 1180, y, 14, '#c7cad2', 500, 234)
    text(stamp(e.time), 1506, y, 13, muted, 500, 78, 'right', 'mono')
  }
  box(347, 515, 220, 5, '#52545c', 4)
  box(347, 515, 220 * p, 5, accent, 4)
  circle(347 + 220 * p, 517, 6, accent)
  text(phaseAt(p), 594, 517, 15, accent)
  const { active } = draw(p, rows, { width: W, height: H })
  maxCrew = Math.max(maxCrew, active)
  text(
    active + ' 个光标     ·     ' + tape.actions.length + ' 条操作',
    1507,
    518,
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
  const movie = join(temp, 'v1', 'cut.mp4')
  await encode([
    '-i',
    movie,
    '-vf',
    'fps=' + fps + ',scale=616:346',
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
    if (i === (Number(process.env.COCUT_COVER_FRAME) || 230))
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
