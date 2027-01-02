import { controlFile, loadControls } from './control-store.js'
import { recordedPoints } from './recording.js'
// The saved edit is authoritative. A rendered movie is optional.
// Project paths come exclusively from local configuration, never from the iframe.
import { readFile, mkdir, stat, lstat, realpath, rename, writeFile, readdir, rm } from 'node:fs/promises'
import { AsyncLocalStorage } from 'node:async_hooks'
import { z } from 'zod'
import { join, basename, dirname, resolve, relative, extname, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { fps, selection, restoreSelection, rebaseSelection } from './web/core.js'
import { publishReference } from './attach.js'
import { registerSoundtracks } from './soundtrack.js'
import { trackOrder } from '../lib/track-order.js'
import { peaks } from './wave.js'

// Versioned npm installs share user state. Source checkouts stay project-local.
const installed = basename(resolve(import.meta.dirname, '../..')) === '@kailun-pan'
export const home = resolve(
  process.env.COCUT_LAB_HOME ||
    (installed ? join(homedir(), '.cocut', 'lab-desktop', 'state') : join(import.meta.dirname, '../runs'))
)
const config = join(home, 'studio-binding.json')
// A pinned panel may be one of several open at once. Keep its project local
// to this RPC, including nested calls to studio() during an edit or export.
export const studioScope = new AsyncLocalStorage()
export const blenderInput = z
  .object({
    path: z.string().min(1).max(4096),
    fps: z.number().positive().max(1000).optional(),
    frameStart: z.number().int().min(-1048574).max(1048574).optional(),
    offsetSeconds: z.number().min(-86400).max(86400).optional(),
    shot: z.string().trim().min(1).max(256).optional(),
  })
  .strict()
const videoResultSchema = z.object({
  schema: z.literal(1),
  path: z.string().max(4096).refine(isAbsolute),
  // Only persisted on first link. Older snapshots have no source generation.
  blenderIdentity: z.string().uuid().optional(),
  blender: blenderInput
    .extend({
      path: z
        .string()
        .max(4096)
        .refine((v) => isAbsolute(v) && /\.blend$/i.test(v)),
    })
    .optional(),
})
const read = async (path) => JSON.parse(await readFile(path, 'utf8'))
// Optional provenance is descriptive only. Never open the referenced files
// or register their paths as playable media. A missing sidecar is normal.
async function readVideoResult(dir) {
  const file = join(dir, 'video-result.json')
  try {
    const info = await lstat(file)
    if (!info.isFile() || info.size > 64 * 1024) return
    return videoResultSchema.safeParse(await read(file)).data
  } catch {
    // A bad or unreadable mapping should not block playback of the saved cut.
  }
}
export async function save(path, data) {
  await mkdir(dirname(path), { recursive: true })
  const tmp = path + '.' + randomUUID()
  await writeFile(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx' })
  await rename(tmp, path)
}
// The folder setup.js makes for the sample. Earlier releases named theirs
// first-light.
export function isSample(dir) {
  const folder = basename(dirname(dirname(dir)))
  return folder === 'promo-' + basename(dir) || folder === 'first-light-' + basename(dir)
}
export async function binding() {
  if (studioScope.getStore()) return studioScope.getStore()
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
  const videoResult = await readVideoResult(dir)
  const cache = join(process.env.COCUT_STUDIO_CACHE || join(home, 'studio'), id, 'v' + version)
  const prefs = controlFile(cache)
  const controls = await lstat(prefs, { bigint: true }).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  const key = JSON.stringify([
    dir,
    cache,
    controls?.isFile() ? String(controls.ino) + ':' + controls.mtimeNs : '',
    version,
    videoResult,
    (await stat(editFile)).mtimeMs,
    (await stat(join(dir, 'library.json'))).mtimeMs,
  ])
  if (cached?.key === key) return cached.value
  const value = build(dir, id, project, folder, editFile, videoResult, cache).then(async (ctx) => {
    if (controls?.isFile()) await loadControls(prefs, ctx.p)
    return ctx
  })
  cached = { key, value }
  try {
    return await value
  } catch (e) {
    if (cached?.key === key) cached = undefined
    throw e
  }
}
async function build(dir, id, project, folder, editFile, videoResult, cache) {
  const draft = project.draft === true
  const baseVersion = draft ? project.baseVersion : project.version
  if (!Number.isSafeInteger(baseVersion) || baseVersion < 1 || baseVersion > project.version)
    throw Error('工程基础版本无效')
  const [edit, analysis, library, verification] = await Promise.all([
    read(editFile),
    read(join(dir, 'analysis.json')),
    read(join(dir, 'library.json')),
    draft ? null : read(join(folder, 'verification.json')),
  ])
  const { rate, frames, storyboard = {} } = edit
  const F = fps(rate),
    version = project.version,
    video = verification?.video ?? {
      frames,
      rate,
      width: Math.ceil(analysis.meta.width / 2) * 2,
      height: Math.ceil(analysis.meta.height / 2) * 2,
    }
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
  const info = await stat(original)
  if (info.size !== project.size || (project.mtime != null && project.mtime !== info.mtimeMs))
    throw Error('原片和工程记录不一致')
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
  const render = draft
    ? undefined
    : await media('cut-v' + version + '.mp4', join(folder, 'cut.mp4'), 'video')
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
  async function binAsset(item, rev) {
    const m = rev === item?.revision ? item : item?.revisions?.find((r) => r.revision === rev)
    if (!m || !/^[-a-f0-9]{36}$/i.test(item.id) || !Number.isSafeInteger(rev))
      throw Error('缺少图层素材版本')
    const id = item.id + '-v' + rev
    const prior = assets.find((a) => a.id === id)
    if (prior) return prior
    const folder = join(dir, 'media', item.id)
    const type = m.kind === 'audio' ? 'audio' : item.code ? 'motion' : m.kind
    const ext = extname(m.path)
    const file = await media(id + ext, join(folder, 'v' + rev + ext), m.kind)
    const entry = {
      id,
      studioId: item.id,
      revision: rev,
      name: item.name,
      kind: m.kind,
      type,
      frames: m.kind === 'image' ? null : Math.round(m.duration * F),
      file,
      audio: m.audio,
      codec: m.codec,
      code: item.code && basename(item.code),
      ...(item.insertSource ? { insertSource: item.insertSource } : {}),
      poster: m.thumb
        ? await media(id + '.thumb.jpg', join(folder, 'v' + rev + '.thumb.jpg'), 'image')
        : undefined,
    }
    assets.push(entry)
    return entry
  }
  for (const c of edit.layers || []) {
    const item = library.items.find((m) => m.id === c.asset)
    const entry = await binAsset(item, c.revision ?? item?.revision)
    const type = c.track.startsWith('a') ? 'audio' : entry.type
    clips.push({ ...c, type, name: entry.name, asset: entry.id })
  }
  // Deleting the last placement shouldn't remove its source from the bin.
  // Unplaced items can still be processing or offline. They are optional.
  for (const item of library.items) {
    if (item.status !== 'ready' || !item.path || item.insertSource) continue
    try {
      await binAsset(item, item.revision)
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
  const music = storyboard.music && storyboard.music !== 'off'
  const base = join(dir, 'v' + baseVersion)
  const baseEdit = draft
    ? await read(join(base, 'edit.json')).catch((e) => {
        if (e.code !== 'ENOENT') throw e
      })
    : edit
  const { soundtrack, soundtracks } = await registerSoundtracks({
    files,
    cache,
    edit,
    baseEdit,
    reuse: (name) => media(name, join(base, 'score.wav'), 'audio'),
    onReady(name, src) {
      const asset = assets.find((a) => a.id === 'score' && a.file === name)
      if (asset?.waveUnavailable) {
        peaks(src)
          .then((wave) => {
            asset.wave = wave
            delete asset.waveUnavailable
          })
          .catch(() => {})
      }
    },
  })
  if (music) {
    assets.push({
      id: 'score',
      kind: 'audio',
      type: 'audio',
      name: '配乐 · ' + storyboard.music,
      frames,
      file: soundtrack,
    })
    clips.push({
      id: 'score',
      track: 'score',
      type: 'audio',
      ...(!storyboard.sounds?.length ? { gain: edit.musicGain ?? 1 } : {}),
      asset: 'score',
      name: '配乐 · ' + storyboard.music,
      at: 0,
      from: 0,
      frames,
    })
  }
  for (const a of assets) {
    if (
      a.kind !== 'audio' &&
      !(a.audio && (a.id === 'main' || clips.some((c) => c.type === 'audio' && c.asset === a.id)))
    )
      continue
    if (a.insertSource === 'main' && assets[0].wave) {
      a.wave = assets[0].wave
      a.audioOffset = assets[0].audioOffset
      continue
    }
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
  for (const lane of new Set([...trackOrder(edit.trackOrder), ...clips.map((c) => c.track)])) {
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
    draft,
    baseVersion,
    edit,
    soundtrack,
    soundtracks,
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
  if (videoResult) {
    p.videoResult = { file: basename(videoResult.path) }
    const b = videoResult.blender
    if (b) {
      p.videoResult.blender = {
        file: basename(b.path),
        frameStart: b.frameStart ?? 1,
        fps: b.fps ?? F,
        offsetSeconds: b.offsetSeconds ?? 0,
        ...(b.shot ? { shot: b.shot } : {}),
      }
    }
  }
  const replay = await recordedPoints(dir, p)

  return {
    p,
    dir,
    edit,
    analysis,
    library,
    project,
    videoResult,
    files,
    cache,
    state: { p, replay, pending: [], events: [], undo: false, redo: false, exporting: false },
  }
}
// Earlier references stay readable by ID, because the user may paste several
// into one message or keep talking about the same clip after an edit.
const history = (cache) => join(dirname(cache), 'selections')
const historyAge = 24 * 60 * 60 * 1000
async function remember(cache, value) {
  const folder = history(cache)
  await save(join(folder, value.selectionId + '.json'), value)
  const names = (await readdir(folder)).filter((n) => /^[a-f0-9-]{36}\.json$/.test(n))
  if (names.length <= 64) return
  const rows = await Promise.all(
    names.map(async (n) => ({ n, at: (await stat(join(folder, n)).catch(() => ({ mtimeMs: 0 }))).mtimeMs }))
  )
  rows.sort((a, b) => b.at - a.at)
  await Promise.all(rows.slice(64).map(({ n }) => rm(join(folder, n), { force: true })))
}
export async function studioFocus({
  project,
  revision,
  picks,
  frame,
  region,
  assetPick,
  elements,
  attach,
  selectionId,
}) {
  const { p, cache } = await studio()
  if (p.id !== project || p.version !== revision) throw Error('工程已变化，请重新选择')
  const s = selection(p, picks, frame, region, assetPick, elements)
  if (s.items.length > 128) throw Error('单次最多引用 128 个片段')
  // A panel that must hand the reference over at the moment of the click
  // names it first. The content is still resolved here, never taken from it.
  const result = {
    ...s,
    updated: Date.now(),
    selectionId: selectionId === undefined ? randomUUID() : z.string().uuid().parse(selectionId),
  }
  await save(join(cache, 'selection.json'), result)
  const live = !!(result.asset || result.frame || result.items.length)
  if (live) await remember(cache, result)
  // Only an editor without its own composer connection hands over to a hook.
  if (attach !== undefined) await publishReference(home, attach && live ? result : null)
  return result
}
export async function studioSelection(selectionId) {
  const { p, cache } = await studio()
  if (selectionId) {
    try {
      const saved = await read(join(history(cache), z.string().uuid().parse(selectionId) + '.json'))
      if (Date.now() - saved.updated < historyAge) {
        const live = rebaseSelection(p, saved)
        if (live) return live
      }
    } catch (e) {
      if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e
    }
  }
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
