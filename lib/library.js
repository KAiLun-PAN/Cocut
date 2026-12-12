// The browser and local agents see the same asset IDs. Only the trusted local
// producer can link an existing path. Browser drops are private project copies.
import { randomUUID } from 'node:crypto'
import { watchFile, unwatchFile } from 'node:fs'
import { mkdir, readFile, writeFile, stat, rename, rm, copyFile, realpath } from 'node:fs/promises'
import { basename, dirname, extname, relative, isAbsolute, resolve, sep, join } from 'node:path'
import { createCanvas } from '@napi-rs/canvas'
import { z } from 'zod'
import { encode, probe, run, inputFlags, sound, displaySize } from './media.js'

export const mediaExt = /\.(?:mov|m4v|mp4|mkv|webm|avi|jpe?g|png|webp|mp3|m4a|aac|flac|ogg|wav)$/i
export const assetFlags = [
  ...inputFlags.slice(0, -1),
  inputFlags.at(-1) + ',image2,png_pipe,jpeg_pipe,webp_pipe,mp3,wav,flac,aac',
]
const keys = [
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.jsx',
  '.tsx',
  '.py',
  '.json',
  '.html',
  '.svg',
  '.css',
  '.swift',
  '.rs',
  '.go',
  '.vue',
  '.svelte',
]
export const assetCommand = z
  .object({
    action: z.enum(['begin', 'progress', 'finish', 'add', 'fail', 'list', 'selected']),
    asset: z.string().uuid().optional(),
    name: z.string().min(1).max(180).optional(),
    file: z.string().max(2048).optional(),
    code: z.string().max(2048).optional(),
    message: z.string().max(160).optional(),
    progress: z.number().min(0).max(100).optional(),
    generation: z.number().int().positive().optional(),
    watch: z.boolean().optional(),
  })
  .strict()
export const selectionSchema = z
  .object({
    asset: z.union([z.literal('main'), z.string().uuid()]),
    clip: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,70}$/)
      .optional(),
    cue: z.number().int().nonnegative().optional(),
    track: z.enum(['v1', 'v2', 'v3', 'a1', 'a2', 'a3', 'sub']).optional(),
    at: z.number().int().nonnegative().optional(),
    from: z.number().int().nonnegative().optional(),
    frames: z.number().int().positive().optional(),
  })
  .strict()
  .nullable()
export async function under(root, file) {
  const path = await realpath(resolve(root, file)),
    rel = relative(root, path)
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw Error('Path outside media root')
  return path
}
export async function atomicJson(file, v) {
  await mkdir(dirname(file), { recursive: true })
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, JSON.stringify(v, null, 2), { mode: 0o600, flag: 'wx' })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}
export async function readJSON(file) {
  return JSON.parse(await readFile(file, 'utf8'))
}
// The audio thumbnail and the timeline use the same decoded peaks. Quiet
// samples stay quiet. Normalize only the display, never the exported audio.
function audioPoster(wave) {
  const canvas = createCanvas(384, 216)
  const c = canvas.getContext('2d')
  c.fillStyle = '#101923'
  c.fillRect(0, 0, 384, 216)
  c.fillStyle = '#84b7e4'
  const peak = Math.max(12, ...wave)
  for (let x = 0; x < 120; x++) {
    const level = Math.max(...wave.slice(x * 6, x * 6 + 6))
    const h = Math.max(2, Math.round((126 * level) / peak))
    c.fillRect(12 + x * 3, 108 - h / 2, 2, h)
  }
  return canvas.toBuffer('image/jpeg', 88)
}
async function describe(file, thumb, signal) {
  const image = /\.(png|jpe?g|webp)$/i.test(file)
  const { streams, format } = JSON.parse(
    await run(
      probe,
      [
        '-v',
        'error',
        ...assetFlags,
        '-show_entries',
        'stream=codec_type,codec_name,width,height,duration:stream_disposition=attached_pic:stream_tags=rotate:stream_side_data_list:format=duration',
        '-of',
        'json',
        file,
      ],
      { signal, timeout: 20000 }
    )
  )
  const v = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const a = streams.find((s) => s.codec_type === 'audio')
  const duration = image ? null : Number(v?.duration || a?.duration || format.duration)
  if (
    (!v && !a) ||
    (image && !v) ||
    v?.width * v?.height > 36000000 ||
    (!image && (!Number.isFinite(duration) || duration < 0.04 || duration > 14400))
  )
    throw Error('无效素材，支持单条最长 4 小时或最多 3600 万像素')
  const kind = image ? 'image' : v ? 'video' : 'audio'
  const wave =
    a && !image && (!v || duration <= 180)
      ? (await sound(file, { audio: true, duration, offset: 0 }, () => {}, signal, -90, false, assetFlags))
          .wave
      : undefined
  if (v) {
    const command = [
      '-map',
      '0:V:0',
      '-vf',
      'scale=384:216:force_original_aspect_ratio=decrease,pad=384:216:(ow-iw)/2:(oh-ih)/2:color=0x101114,setsar=1',
    ]
    await encode(
      [
        ...(kind === 'video' ? ['-ss', String(Math.min(2, duration * 0.25))] : []),
        ...assetFlags,
        '-i',
        file,
        ...command,
        '-frames:v',
        '1',
        '-q:v',
        '3',
        thumb,
      ],
      { signal, timeout: 40000 }
    )
  } else await writeFile(thumb, audioPoster(wave))
  if (!(await stat(thumb)).size) throw Error('无法解码缩略图')
  return {
    kind,
    duration,
    wave,
    ...displaySize(v),
    audio: !!a,
    codec: v?.codec_name || a?.codec_name,
  }
}
function expose(item) {
  const { path, thumb, code, linked, revisions, ...safe } = item
  const history = revisions?.map(({ revision, kind, duration, width, height, audio, codec, wave }) => ({
    revision,
    kind,
    duration,
    width,
    height,
    audio,
    codec,
    wave,
  }))
  return {
    ...safe,
    ...(history?.length ? { history } : {}),
    codeName: code ? basename(code) : undefined,
    linked: !!linked,
  }
}
function publicItem(item) {
  const { wave, history, ...info } = expose(item)
  return { ...info, file: item.linked || item.path, code: item.code }
}
const stamp = async (file) => {
  const s = await stat(file)
  if (!s.isFile() || !s.size) throw Error('Expected a nonempty local file')
  return s.size + '-' + s.mtimeMs
}
export class Library {
  constructor({ dir, id, root, mediaRoot, notify, signal, source }) {
    this.dir = dir
    this.id = id
    this.root = root
    this.mediaRoot = mediaRoot
    this.notify = notify
    this.signal = signal
    this.source = source
    this.items = new Map()
    this.watchers = new Map()
    this.selection = null
    this.writes = Promise.resolve()
  }
  save() {
    const content = structuredClone({ items: [...this.items.values()], selection: this.selection })
    this.writes = this.writes
      .catch(() => {})
      .then(() => atomicJson(join(this.dir, 'library.json'), content))
    return this.writes
  }
  async restore() {
    const { items, selection } = await readJSON(join(this.dir, 'library.json'))
    for (const it of items) {
      const id = z.string().uuid().parse(it.id)
      if (it.revision) {
        const folder = await under(this.dir, join(this.dir, 'media', id))
        for (const entry of [it, ...it.revisions]) {
          if (!mediaExt.test(entry.path) || !entry.thumb.endsWith('.thumb.jpg'))
            throw Error('Invalid material in saved project')
          entry.path = await under(folder, entry.path)
          entry.thumb = await under(folder, entry.thumb)
        }
      }
      if (it.linked) it.linked = await under(this.mediaRoot, it.linked).catch(() => null)
      if (it.code) it.code = await under(this.mediaRoot, it.code).catch(() => null)
      if (it.busy || ['processing', 'uploading', 'generating'].includes(it.status)) {
        it.busy = false
        it.status = 'failed'
        it.message = '上次生成中断'
      }
      this.items.set(id, it)
      if (it.linked) this.watch(it)
    }
    this.selection = selectionSchema.parse(selection)
    await this.save()
  }
  async canLink(path) {
    return !!(await under(this.mediaRoot, path).catch(() => null))
  }
  snapshot() {
    return { assets: [...this.items.values()].map(expose), selection: this.selection }
  }
  async changed(it) {
    this.notify('asset', expose(it))
    await this.save()
    if (this.selection?.asset === it.id) await this.select(this.selection)
  }
  get(id, revision) {
    const it = this.items.get(id)
    if (!it) throw Error('Unknown asset')
    if (revision && it.revision !== revision) {
      const old = it.revisions?.find((v) => v.revision === revision)
      if (!old) throw Error('Unknown asset revision')
      return { ...old, name: it.name, id: it.id }
    }
    return it
  }
  context() {
    const s = this.selection
    if (!s) return null
    const item =
      s.asset === 'main'
        ? {
            id: 'main',
            name: this.source.name || basename(this.source.path),
            file: this.source.path,
            kind: 'video',
          }
        : publicItem(this.get(s.asset))
    return { project: this.id, ...s, item }
  }
  async select(selection, focused = true) {
    if (selection?.asset && selection.asset !== 'main') this.get(selection.asset)
    this.selection = selection
    const context = this.context()
    this.notify('selection', selection)
    const current = { project: this.id, selected: context, at: Date.now() }
    await this.save()
    if (!focused) return selection
    this.writes = this.writes
      .catch(() => {})
      .then(() => atomicJson(join(this.root, 'selection.json'), current))
    await this.writes
    return selection
  }
  create(name, kind = 'local') {
    if (this.items.size >= 300) throw Error('素材库已满，最多 300 项')
    const it = {
      id: randomUUID(),
      name,
      origin: kind,
      revision: 0,
      generation: 1,
      status: 'generating',
      progress: 0,
      revisions: [],
    }
    this.items.set(it.id, it)
    return it
  }
  async ingest(it, file, { linked = false, uploaded = false, code, generation = it.generation } = {}) {
    if (it.busy || generation !== it.generation)
      throw Error('Stale material generation or import in progress')
    if (!mediaExt.test(file)) throw Error('Unsupported media file')
    const target = join(this.dir, 'media', it.id)
    const version = it.revision + 1
    const path = join(target, 'v' + version + extname(file).toLowerCase()),
      thumb = join(target, 'v' + version + '.thumb.jpg')
    it.busy = true
    it.status = 'processing'
    it.message = '读取媒体信息'
    try {
      await this.changed(it)
      await mkdir(target, { recursive: true })
      const before = await stamp(file)
      if (uploaded) await rename(file, path)
      else await copyFile(file, path)
      const meta = await describe(path, thumb, this.signal)
      if (!uploaded && (await stamp(file)) !== before) throw Error('素材还在写入，请等生成完成')
      if (it.revision && it.kind !== meta.kind) throw Error('更新时不能改变媒体类型')
      if (it.revision)
        it.revisions.push({
          revision: it.revision,
          path: it.path,
          thumb: it.thumb,
          kind: it.kind,
          duration: it.duration,
          width: it.width,
          height: it.height,
          audio: it.audio,
          codec: it.codec,
          wave: it.wave,
        })
      this.unwatch(it.id)
      Object.assign(it, meta, {
        path,
        thumb,
        code: code ?? it.code,
        linked: linked ? file : undefined,
        revision: version,
        status: 'ready',
        message: '',
        progress: 100,
        busy: false,
      })
      if (linked) this.watch(it)
    } catch (e) {
      await Promise.allSettled([rm(path, { force: true }), rm(thumb, { force: true })])
      it.busy = false
      it.status = 'failed'
      it.message = '素材解析失败，检查格式或重新生成'
      await this.changed(it)
      throw e
    }
    await this.changed(it)
    return publicItem(it)
  }
  watch(it) {
    this.unwatch(it.id)
    let timer,
      retry = 0
    const file = it.linked
    const update = async () => {
      if (it.busy || it.linked !== file || this.signal.aborted || !this.watchers.has(it.id)) return
      try {
        const path = await under(this.mediaRoot, file)
        if (path !== file) throw Error('Material path changed')
        await this.ingest(it, file, { linked: true })
        retry = 0
      } catch {
        if (++retry <= 3) timer = setTimeout(update, 1500)
      }
    }
    const change = (now, old) => {
      if (now.mtimeMs === old.mtimeMs && now.size === old.size) return
      clearTimeout(timer)
      retry = 0
      if (now.size && !it.busy) timer = setTimeout(update, 1200)
    }
    watchFile(file, { persistent: false, interval: 800 }, change)
    this.watchers.set(it.id, () => {
      unwatchFile(file, change)
      clearTimeout(timer)
    })
  }
  unwatch(id) {
    this.watchers.get(id)?.()
    this.watchers.delete(id)
  }
  close() {
    for (const id of this.watchers.keys()) this.unwatch(id)
  }
  async command(raw) {
    const { action, asset, file, name, code, progress, message, generation, watch } =
      assetCommand.parse(raw)
    if (action === 'list') return { project: this.id, assets: [...this.items.values()].map(publicItem) }
    if (action === 'selected') return this.context()
    const src = code ? await under(this.mediaRoot, code) : null
    if (src && (!keys.includes(extname(src).toLowerCase()) || !(await stat(src)).isFile()))
      throw Error('Expected an existing source or project file')
    const input = file ? await under(this.mediaRoot, file) : null
    if (['finish', 'add'].includes(action) && (!input || !mediaExt.test(input)))
      throw Error('Expected an existing media file')
    if (!asset && !['begin', 'add'].includes(action)) throw Error('Missing asset ID')
    const it = asset
      ? this.get(asset)
      : this.create(
          name || (input ? basename(input) : '生成素材'),
          src || action === 'begin' ? 'generated' : 'linked'
        )
    if (it.busy || (generation != null && generation !== it.generation))
      throw Error('Stale material generation or import in progress')
    if (['finish', 'fail'].includes(action) && it.status !== 'generating')
      throw Error('Generation has ended. Begin a new revision first.')
    if (action === 'begin') {
      if (asset) {
        it.generation++
        this.unwatch(it.id)
      }
      Object.assign(it, {
        origin: 'generated',
        name: name || it.name,
        code: src || it.code,
        status: 'generating',
        progress: 0,
        message: message || '正在生成',
      })
    } else if (action === 'fail') {
      it.status = 'failed'
      it.message = message || '生成失败'
      if (it.linked) this.watch(it)
    } else if (action === 'progress') {
      if (it.status !== 'generating') throw Error('Generation has ended')
      it.message = message || it.message
      it.progress = progress ?? it.progress
    } else return this.ingest(it, input, { code: src, linked: watch !== false, generation })
    await this.changed(it)
    return publicItem(it)
  }
}
