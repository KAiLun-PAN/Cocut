import { recordedPoints } from './recording.js'
// A saved Studio edit and its matching render are the source of truth.
// Project paths come exclusively from local configuration, never from the iframe.
import { readFile, mkdir, stat, realpath, rename, writeFile } from 'node:fs/promises'
import { join, basename, dirname, resolve, relative, extname, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { fps, selection, restoreSelection } from './web/core.js'
import { peaks } from './wave.js'

// Versioned npm installs share user state. Source checkouts stay project-local.
const installed = basename(resolve(import.meta.dirname, '../..')) === '@kailun-pan'
const home = resolve(
  process.env.COCUT_LAB_HOME ||
    (installed ? join(homedir(), '.cocut', 'lab-desktop', 'state') : join(import.meta.dirname, '../runs'))
)
const config = join(home, 'studio-binding.json')
const read = async (path) => JSON.parse(await readFile(path, 'utf8'))
export async function save(path, data) {
  await mkdir(dirname(path), { recursive: true })
  const tmp = path + '.' + randomUUID()
  await writeFile(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx' })
  await rename(tmp, path)
}
export async function binding() {
  if (process.env.COCUT_STUDIO_PROJECT) return resolve(process.env.COCUT_STUDIO_PROJECT)
  if (process.env.COCUT_LAB) return null
  try {
    return resolve(home, (await read(config)).directory)
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw e
  }
}
const within = async (base, path) => {
  const real = await realpath(path)
  const rel = relative(base, real)
  if (isAbsolute(rel) || rel.startsWith('../') || rel === '..') throw Error('素材不在本工程内')
  return real
}
let cached
export async function studio(directory = undefined) {
  const dir = await realpath(directory || (await binding()))
  const id = basename(dir)
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id) || basename(dirname(dir)) !== '.cocut')
    throw Error('请指定 .cocut 下的工程 ID 目录')
  const project = await read(join(dir, 'project.json'))
  const version = project.version
  if (!Number.isSafeInteger(version) || version < 1) throw Error('请先保存工程')
  const folder = join(dir, 'v' + version)
  const editFile = join(folder, 'edit.json')
  const key = JSON.stringify([
    dir,
    version,
    (await stat(editFile)).mtimeMs,
    (await stat(join(dir, 'library.json'))).mtimeMs,
  ])
  if (cached?.key === key) return cached.value
  const value = build(dir, id, project, folder, editFile)
  cached = { key, value }
  try {
    return await value
  } catch (e) {
    if (cached?.key === key) cached = undefined
    throw e
  }
}
async function build(dir, id, project, folder, editFile) {
  const [edit, analysis, library, verification] = await Promise.all([
    read(editFile),
    read(join(dir, 'analysis.json')),
    read(join(dir, 'library.json')),
    read(join(folder, 'verification.json')),
  ])
  const { rate, frames, storyboard = {} } = edit
  const F = fps(rate),
    version = project.version,
    video = verification.video
  if (video.frames !== frames || fps(video.rate) !== F) throw Error('工程和成片帧数或速率不匹配')
  const files = new Map(),
    assets = [],
    clips = [],
    tracks = []
  const media = async (name, path, kind, base = dir) => {
    const src = await within(base, path)
    files.set(name, { src, kind })
    return name
  }
  const track = (id, name, color, type) => {
    if (!tracks.some((t) => t.id === id)) tracks.push({ id, name, color, type })
  }
  const thumbnail = async (from) => {
    if (!analysis.thumbs?.length) return
    const t = analysis.thumbs.reduce((a, b) =>
      Math.abs(b.time - from / F) < Math.abs(a.time - from / F) ? b : a
    )
    const file = 'thumb-' + String(t.index + 1).padStart(3, '0') + '.jpg'
    return media(file, join(dir, file), 'image')
  }
  const sourceRoot = dirname(dirname(dir))
  const original = join(sourceRoot, basename(project.path))
  if ((await stat(original)).size !== project.size) throw Error('原片和工程记录不一致')
  assets.push({
    id: 'main',
    kind: 'video',
    type: 'video',
    name: basename(original),
    frames: analysis.meta.frames,
    audio: !!analysis.meta.audio,
    audioOffset: analysis.meta.offset || 0,
    file: await media('original' + extname(original), original, 'video', sourceRoot),
    poster: await thumbnail(0),
    revision: 1,
  })
  const render = await media('cut-v' + version + '.mp4', join(folder, 'cut.mp4'), 'video')
  for (const [index, s] of edit.spans.entries()) {
    const take = analysis.reel?.shots?.find((t) => s.from >= t.pos && s.to <= t.pos + t.count)
    clips.push({
      id: s.id || 's' + index,
      track: 'v1',
      type: 'video',
      name: '镜头 ' + (index + 1),
      asset: 'main',
      at: s.at,
      from: s.from,
      frames: s.to - s.from,
      gain: s.gain ?? 1,
      poster: await thumbnail(s.from),
      metadata: { span: index, sourceAsset: take?.asset, sourceOffset: take?.pos },
    })
  }
  function timed(list, prefix, type, track, label) {
    for (const [index, c] of (list || []).entries()) {
      const at = Math.round(c.start * F)
      const text = type === 'caption' ? c.text : [c.title, ...(c.lines || [])].filter(Boolean).join(' · ')
      clips.push({
        id: prefix + index,
        type,
        track,
        at,
        from: 0,
        frames: Math.max(1, Math.round(c.end * F) - at),
        name: label + ' ' + (c.id ?? c.cue ?? index + 1),
        text,
        ...(type === 'caption' ? { x: c.x, y: c.y } : {}),
        metadata: { cue: c.id ?? c.cue, index, layout: c.kind, highlight: c.highlight, title: c.title },
      })
    }
  }
  timed(edit.captions, 'caption-', 'caption', 'sub', '字幕')
  timed(storyboard.scenes, 'scene-', 'title', 'title', '图文')
  for (const [index, c] of (storyboard.shots || []).entries())
    clips.push({
      id: 'camera-' + index,
      track: 'camera',
      type: 'camera',
      name: '推近 ' + Math.round(c.zoom * 100) + '%',
      at: c.at,
      frames: c.frames,
      from: 0,
      metadata: { index, zoom: c.zoom },
    })
  // Sound cues are point events. Do not invent a duration for the decay.
  for (const [index, c] of (storyboard.sounds || []).entries())
    clips.push({
      id: 'sound-' + index,
      track: 'sfx',
      type: 'sound',
      name: c.type,
      at: Math.round(c.time * F),
      frames: 1,
      from: 0,
      gain: c.gain,
      metadata: { index, trigger: true },
    })
  for (const c of edit.layers || []) {
    const item = library.items.find((m) => m.id === c.asset)
    const rev = c.revision ?? item?.revision
    const m = rev === item?.revision ? item : item?.revisions?.find((r) => r.revision === rev)
    if (!m || !/^[-a-f0-9]{36}$/i.test(c.asset) || !Number.isSafeInteger(rev))
      throw Error('缺少图层素材版本')
    const asset = c.asset + '-v' + rev
    const folder = join(dir, 'media', c.asset)
    const type = m.kind === 'audio' ? 'audio' : item.code ? 'motion' : m.kind
    if (!assets.some((a) => a.id === asset)) {
      const ext = extname(m.path)
      const file = await media(asset + ext, join(folder, 'v' + rev + ext), m.kind)
      assets.push({
        id: asset,
        studioId: c.asset,
        revision: rev,
        name: item.name,
        kind: m.kind,
        type,
        frames: Math.round(m.duration * F),
        file,
        audio: m.audio,
        code: item.code && basename(item.code),
        poster: m.thumb
          ? await media(asset + '.thumb.jpg', join(folder, 'v' + rev + '.thumb.jpg'), 'image')
          : undefined,
      })
    }
    clips.push({ ...c, type, name: item.name, asset })
  }
  if (storyboard.music && storyboard.music !== 'off') {
    assets.push({
      id: 'score',
      kind: 'audio',
      type: 'audio',
      name: '配乐 · ' + storyboard.music,
      frames,
      file: await media('score-v' + version + '.wav', join(folder, 'score.wav'), 'audio'),
    })
    clips.push({
      id: 'score',
      track: 'score',
      type: 'audio',
      asset: 'score',
      name: '配乐 · ' + storyboard.music,
      at: 0,
      from: 0,
      frames,
    })
  }
  for (const a of assets) {
    if (a.kind !== 'audio' && !(a.id === 'main' && a.audio)) continue
    // A missing preview envelope must never prevent opening a saved edit.
    try {
      a.wave = await peaks(files.get(a.file).src)
    } catch {
      a.waveUnavailable = true
    }
  }
  const labels = {
    title: '图文',
    sub: '字幕',
    v1: '主视频',
    camera: '镜头运动',
    score: '配乐',
    sfx: '音效点',
  }
  for (const lane of [
    'title',
    'sub',
    'v3',
    'v2',
    'v1',
    'a2',
    'a3',
    'score',
    'camera',
    'sfx',
    ...clips.map((c) => c.track),
  ]) {
    const c = clips.find((c) => c.track === lane)
    if (c)
      track(
        lane,
        labels[lane] ||
          lane.toUpperCase() + ' ' + (c.type === 'audio' ? '音频' : c.type === 'motion' ? '动效' : '画面'),
        {
          title: '#edb16e',
          sub: '#beabff',
          camera: '#c1a576',
          motion: '#ef91b1',
          video: '#78abf9',
          audio: '#66c3b2',
        }[lane] ||
          { audio: '#6cd8c6', motion: '#ef91b1', sound: '#98ccaa' }[c.type] ||
          '#78abf9',
        c.type
      )
  }
  const p = {
    id,
    version,
    revision: version,
    studio: true,
    captionStyle: storyboard.style,
    render,
    name: project.name,
    frames,
    rate,
    width: video.width,
    height: video.height,
    tracks,
    clips,
    assets,
  }
  const replay = await recordedPoints(dir, p)
  const cache = join(process.env.COCUT_STUDIO_CACHE || join(home, 'studio'), id, 'v' + version)
  return {
    p,
    dir,
    files,
    cache,
    state: { p, replay, pending: [], events: [], undo: false, redo: false, exporting: false },
  }
}
export async function studioFocus({ project, revision, picks, frame }) {
  const { p, cache } = await studio()
  if (p.id !== project || p.version !== revision) throw Error('工程已变化，请重新选择')
  const s = selection(p, picks, frame)
  if (s.items.length > 128) throw Error('单次最多引用 128 个片段')
  const result = { ...s, updated: Date.now(), selectionId: randomUUID() }
  await save(join(cache, 'selection.json'), result)
  return result
}
export async function studioSelection() {
  const { p, cache } = await studio()
  try {
    const saved = restoreSelection(p, await read(join(cache, 'selection.json')))
    if (saved) return saved
  } catch (e) {
    if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e
  }
  return { project: p.id, items: [] }
}
export async function bind(directory) {
  if (!directory) throw Error('请指定 .cocut 下的工程 ID 目录')
  const ctx = await studio(directory)
  await save(config, { directory: relative(home, ctx.dir) })
  return ctx
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { p } = await bind(process.argv[2])
  console.log('已连接 Studio', p.id, 'v' + p.version, p.tracks.length, p.clips.length)
}
