import { peaks } from './wave.js'
import { randomUUID } from 'node:crypto'
import { mkdir, copyFile, readFile, writeFile } from 'node:fs/promises'
import { join, resolve, basename, extname } from 'node:path'
import { fps } from './web/core.js'
// Explicit, one-time conversion. Never write to the classic Studio project.
const [input, video, target = 'runs/lab'] = process.argv.slice(2)
if (!video) throw Error('node lab/seed.js <Studio project UUID directory> <original video> [destination]')
const root = resolve(target),
  media = join(root, 'media')
await mkdir(root, { recursive: true })
await mkdir(media)
const read = async (name) => JSON.parse(await readFile(join(input, name), 'utf8'))
const project = await read('project.json'),
  v = 'v' + project.version
const edit = await read(v + '/edit.json'),
  analysis = await read('analysis.json'),
  library = await read('library.json')
const { frames, rate } = edit,
  F = fps(rate)
const tracks = [],
  clips = [],
  assets = []
const track = (id, name, color, type = id) => tracks.push({ id, name, color, type })
track('title', '图文', '#edb16e')
track('sub', '字幕', '#beabff')
track('motion', '代码动效', '#ef91b1')
track('main', '主视频', '#78abf9', 'video')
track('fx', '提示音', '#6cd8c6', 'audio')
if (edit.storyboard?.music !== 'off' && edit.storyboard?.music) track('score', '配乐', '#66c3b2', 'audio')
async function file(src, name = basename(src)) {
  await copyFile(src, join(media, name))
  return name
}
const poster = await file(join(input, 'thumb-001.jpg'))
assets.push({
  id: 'main',
  name: basename(video),
  file: await file(video),
  kind: 'video',
  type: 'video',
  frames: analysis.meta.frames,
  poster,
  audio: !!analysis.meta.audio,
  audioOffset: analysis.meta.offset || 0,
})
for (const [i, s] of edit.spans.entries()) {
  const thumb = analysis.thumbs.reduce((a, b) =>
    Math.abs(b.time - s.from / F) < Math.abs(a.time - s.from / F) ? b : a
  )
  const name = 'thumb-' + String(thumb.index + 1).padStart(3, '0') + '.jpg'
  clips.push({
    id: 'shot' + i,
    type: 'video',
    track: 'main',
    asset: 'main',
    name: '镜头 ' + (i + 1),
    at: s.at,
    from: s.from,
    frames: s.to - s.from,
    gain: s.gain ?? 1,
    poster: await file(join(input, name)),
  })
}
for (const [i, c] of edit.captions.entries()) {
  const at = Math.round(c.start * F)
  clips.push({
    id: 'caption' + i,
    type: 'caption',
    track: 'sub',
    name: '字幕 ' + (i + 1),
    at,
    from: 0,
    frames: Math.round(c.end * F) - at,
    text: c.text,
    color: '#ffffff',
    y: 0.78,
    scale: 0.92,
  })
}
for (const [i, s] of (edit.storyboard?.scenes || []).entries()) {
  const at = Math.round(s.start * F)
  clips.push({
    id: 'title' + i,
    type: 'title',
    track: 'title',
    name: '图文 ' + (i + 1),
    at,
    from: 0,
    frames: Math.round(s.end * F) - at,
    text: s.title || s.lines.join(' · '),
    color: '#cdff73',
    y: 0.18,
    scale: 0.92,
    metadata: { cue: s.cue, layout: s.kind },
  })
}
for (const c of edit.layers || []) {
  const m = library.items.find((x) => x.id === c.asset),
    audio = m.kind === 'audio',
    type = audio ? 'audio' : 'motion'
  const dir = join(input, 'media', m.id),
    src = 'v' + c.revision
  if (!assets.some((a) => a.id === m.id))
    assets.push({
      id: m.id,
      name: m.name,
      kind: m.kind,
      type,
      frames: Math.round(m.duration * F),
      file: await file(join(dir, src + extname(m.path)), m.id + extname(m.path)),
      poster: await file(join(dir, src + '.thumb.jpg'), m.id + '.jpg'),
      code: m.code ? await file(join(resolve(video, '..'), basename(m.code))) : undefined,
    })
  clips.push({ ...c, type, track: audio ? 'fx' : 'motion', name: m.name })
}
if (tracks.some((x) => x.id === 'score')) {
  assets.push({
    id: 'score',
    name: '背景配乐',
    file: await file(join(input, v, 'score.wav')),
    kind: 'audio',
    type: 'audio',
    frames,
  })
  clips.push({
    id: 'score',
    asset: 'score',
    type: 'audio',
    track: 'score',
    name: '配乐',
    at: 0,
    frames,
    from: 0,
    gain: 0.28,
  })
}
const p = {
  id: randomUUID(),
  name: project.name,
  revision: 1,
  rate,
  frames,
  width: 540,
  height: 960,
  tracks,
  clips,
  assets,
}
for (const m of assets) if (m.kind === 'audio' || m.audio) m.wave = await peaks(join(media, m.file))
await writeFile(join(root, 'start.json'), JSON.stringify(p, null, 2), { flag: 'wx' })
console.log(root, frames, clips.length, assets.length)
