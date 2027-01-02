// A finished movie is a single editable source. Never rerender it to make a
// Studio project or let subsequent renders at the same path change old edits.
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import {
  access,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
} from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { plan } from '../lib/edit.js'
import { encode, inputFlags, inspect, sound } from '../lib/media.js'
import { editSchema } from '../lib/options.js'
import { binding, blenderInput, home, isSample, save, studio, studioScope } from './studio.js'
import { browserUrl } from './browser-links.js'
import { fingerprint } from './writeback.js'

const root = join(home, 'video-results')
const projectId = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
export const videoRoute = z.string().regex(/^\/video\/[a-f0-9-]{36}$/)
const location = (id) => join(root, id, '.cocut', id)
const videoArgs = z
  .object({
    path: z.string().min(1).max(4096).optional(),
    name: z.string().trim().min(1).max(256).optional(),
    blender: blenderInput.optional(),
    project: projectId.optional(),
  })
  .strict()
export const videoInput = videoArgs.refine(
  ({ project, path, name, blender }) => (project ? !path && !name && !blender : !!path),
  {
    message: '请提供本地视频路径，或仅用 project 打开已有视频工程',
  }
)

async function localFile(input, kind) {
  if (!isAbsolute(input) || /[\x00-\x1f]/.test(input)) throw Error(kind + '需要本地绝对路径')
  const path = await realpath(input).catch(() => {
    throw Error(kind + '文件已离线或不可读')
  })
  const info = await lstat(path)
  if (!info.isFile() || !info.size) throw Error(kind + '需要非空的本地普通文件')
  await access(path, constants.R_OK)
  return path
}

// Deterministic UUIDv8 for this local generation, without scanning a whole
// recording. Concurrent imports publish to the same nonempty directory.
async function identity(path) {
  const s = await lstat(path, { bigint: true })
  if (!s.isFile()) throw Error('视频文件已变化')
  const hash = createHash('sha256')
    .update(JSON.stringify([path, ...[s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].map(String)]))
    .digest()
  hash[6] = (hash[6] & 15) | 128
  hash[8] = (hash[8] & 63) | 128
  return hash.toString('hex', 0, 16).replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5')
}

async function knownDirectory(id) {
  projectId.parse(id)
  const dir = location(id)
  const actual = await realpath(dir).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  if (!actual) return
  if (actual !== join(await realpath(home), 'video-results', id, '.cocut', id))
    throw Error('视频工程目录不可用')
  return actual
}

// A Studio timeline may live outside video-results. Register only a timeline
// the local installation has actually opened or exported, never a client path.
const studioId = z.string().uuid()
const studioRecord = (id) => join(home, 'studio-links', studioId.parse(id) + '.json')
async function registeredStudio(id) {
  const record = await readFile(studioRecord(id), 'utf8').catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  if (record === undefined) return
  const { directory } = JSON.parse(record)
  if (
    basename(directory) !== id ||
    basename(dirname(directory)) !== '.cocut' ||
    (await realpath(directory)) !== directory
  )
    throw Error('已关联的 Studio 工程目录发生变化')
  return directory
}
async function rememberStudio(id, dir) {
  if (projectId.safeParse(id).success) return
  const previous = await registeredStudio(id)
  if (previous && previous !== dir) throw Error('同一工程编号已关联其他目录，请检查工程副本')
  if (!previous) await save(studioRecord(id), { directory: dir })
}

// Opaque project IDs, never a path from an iframe. Only the current RPC
// sees this binding. Background polls and other open tabs remain independent.
export async function inVideoProject(id, run, required = false) {
  if (!required && !projectId.safeParse(id).success) {
    const dir = studioId.safeParse(id).success && (await registeredStudio(id))
    if (!dir) return run()
    const current = await binding()
    if (current && basename(current) === id && (await realpath(current)) !== dir)
      throw Error('同一工程编号对应多个目录，请检查工程副本')
    return studioScope.run(dir, run)
  }
  const dir = await knownDirectory(id)
  if (!dir) throw Error('找不到此视频工程，请重新打开本地视频')
  return studioScope.run(dir, run)
}

async function createDraft(stage, id, path, name, blender, blenderIdentity) {
  // Reject non-media inputs before copying potentially large files.
  const meta = await inspect(path)
  const dir = join(stage, '.cocut', id)
  await mkdir(dir, { recursive: true })
  const source = join(stage, basename(path))
  // COPYFILE_FICLONE falls back to an independent copy off APFS/reflink.
  await copyFile(path, source, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
  if ((await identity(path)) !== id) throw Error('视频仍在写入，请完成渲染后再打开')
  const { size, mtimeMs } = await stat(source)
  // Studio edits on a CFR grid, even for sources without a frame count.
  meta.frames = Math.round(meta.duration * meta.fps)
  const poster = join(dir, 'thumb-001.jpg')
  await encode(
    [
      ...inputFlags,
      '-i',
      source,
      '-map',
      '0:V:0',
      '-frames:v',
      1,
      '-vf',
      'scale=320:180:force_original_aspect_ratio=decrease',
      '-q:v',
      3,
      poster,
    ],
    { timeout: 30000 }
  )
  if (!(await stat(poster)).size) throw Error('没有可预览的视频帧')
  const audio = await sound(source, meta, () => {})
  const analysis = { meta, audio, cues: [], retakes: [], thumbs: [{ index: 0, time: 0 }] }
  const options = editSchema.parse({
    mode: 'manual',
    style: 'plain',
    voice: 'keep',
    music: 'off',
    sfx: false,
    camera: 'fixed',
    primary: [{ id: 's0', from: 0, to: meta.frames }],
    layers: [],
  })
  const edit = plan(analysis, options)
  const change = {
    project: id,
    version: 1,
    previous: 0,
    baseVersion: 1,
    past: [],
    future: [],
    changed: ['s0'],
    fingerprint: fingerprint(options),
  }
  const project = {
    version: 1,
    baseVersion: 1,
    draft: true,
    name: name || basename(path),
    path: join(await realpath(root), id, basename(path)),
    size,
    mtime: mtimeMs,
  }
  const sidecar = {
    schema: 1,
    path,
    ...(blender ? { blender: mapping(blender, meta.fps), blenderIdentity } : {}),
  }
  for (const [file, doc] of Object.entries({
    project,
    analysis,
    library: { items: [] },
    'video-result': sidecar,
    'v1/options': options,
    'v1/edit': edit,
    'v1/change': change,
  }))
    await save(join(dir, file + '.json'), doc)
}

const mapping = (b, fps) => ({ fps, frameStart: 1, offsetSeconds: 0, ...b })
// A render can be delivered before its Blender metadata is known. Linking
// the source later must preserve all existing edits and any prior mapping.
async function attachBlender(dir, blender, blenderIdentity) {
  const lock = join(dir, '.link-blender')
  await mkdir(lock)
  try {
    const { videoResult } = await studio()
    if (!videoResult || videoResult.blender) throw Error('视频工程来源已变化，请重新打开')
    const linked = { ...videoResult, blender, blenderIdentity }
    await save(join(dir, 'video-result.json'), linked)
    return linked
  } finally {
    await rmdir(lock)
  }
}

// A stored snapshot remains editable if the external render has been replaced.
// Don't direct a follow-up edit to stale or missing source files.
export async function sourceStatus(id, { path, blender, blenderIdentity }) {
  const current = await identity(path).catch(() => null)
  const sourceStatus = !current ? 'offline' : current === id ? 'online' : 'changed'
  if (!blender) return { sourceStatus }
  const file = await localFile(blender.path, 'Blender').catch(() => null)
  const revision = file === blender.path && (await identity(file).catch(() => null))
  // Never pin the current file retroactively for a legacy render.
  const blenderStatus = !revision
    ? 'offline'
    : blenderIdentity && blenderIdentity !== revision
      ? 'changed'
      : 'online'
  return { sourceStatus, blenderStatus }
}

export async function openVideoResult(input) {
  const { path: file, project, name, blender } = videoInput.parse(input)
  const path = file && (await localFile(file, '视频'))
  if (blender) {
    blender.path = await localFile(blender.path, 'Blender')
    if (!/\.blend$/i.test(blender.path)) throw Error('Blender 源文件扩展名应为 .blend')
  }
  // Snapshot before media analysis, which may take long enough for a new save.
  const blenderIdentity = blender && (await identity(blender.path))
  const id = project || (await identity(path))
  let created = false
  if (path && !(await knownDirectory(id))) {
    await mkdir(root, { recursive: true, mode: 0o700 })
    if (!(await lstat(root)).isDirectory()) throw Error('视频工程根目录不可用')
    const stage = await mkdtemp(join(root, '.import-'))
    try {
      await createDraft(stage, id, path, name, blender, blenderIdentity)
      try {
        await rename(stage, join(root, id))
        created = true
      } catch (e) {
        if (!['EEXIST', 'ENOTEMPTY'].includes(e.code) || !(await knownDirectory(id))) throw e
      }
    } finally {
      if (!created) await rm(stage, { recursive: true, force: true })
    }
  }
  return inVideoProject(
    id,
    async () => {
      const { p, dir, project: manifest, videoResult, files, analysis } = await studio()
      if (!videoResult || (path && videoResult.path !== path)) throw Error('视频工程来源记录不匹配')
      const info = await lstat(files.get(p.assets[0].file).src).catch(() => null)
      if (!info?.isFile() || info.size !== manifest.size || info.mtimeMs !== manifest.mtime)
        throw Error('工程内的视频已离线或变化')
      let linked = videoResult
      if (blender) {
        const requested = mapping(blender, analysis.meta.fps)
        if (!videoResult.blender) linked = await attachBlender(dir, requested, blenderIdentity)
        else if (!isDeepStrictEqual(requested, videoResult.blender))
          throw Error('此工程的 Blender 来源与本次参数不同，已保留原记录')
      }
      return {
        project: id,
        version: p.version,
        created,
        directory: dir,
        frames: p.frames,
        rate: p.rate,
        audio: p.assets[0].audio,
        width: p.width,
        height: p.height,
        ...(await sourceStatus(id, linked)),
      }
    },
    true
  )
}

// Link an unmodified Studio export back to its layered edit. This index
// contains no paths and is consulted only for the exact authorized file.
const receipt = async (path) => join(home, 'export-links', (await identity(path)) + '.json')
export async function rememberExport(path, project, version, dir) {
  await rememberStudio(project, dir)
  await save(await receipt(await realpath(path)), { project, version })
}
async function originalProject(file) {
  const path = await localFile(file, '视频')
  const record = await readFile(await receipt(path), 'utf8').catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  if (record)
    return z
      .object({ project: z.string().uuid(), version: z.number().int().positive() })
      .parse(JSON.parse(record))
}

// A link can target an existing bound Studio edit even if it wasn't imported
// from a movie. Never use a different binding when a project was specified.
export const linkInput = videoArgs.extend({ project: z.string().uuid().optional() })
export async function launchLink(input) {
  const args = linkInput.parse(input)
  if (args.path && !args.project) {
    const exported = await originalProject(args.path)
    if (exported) {
      const result = await launchLink({ project: exported.project })
      result.structuredContent.exportVersion = exported.version
      // Never attach a single shot's source mapping to an entire edited movie.
      if (args.blender) result.structuredContent.keptProjectSources = true
      return result
    }
  }
  if (args.path || args.name || args.blender || projectId.safeParse(args.project).success)
    return launchVideo(args)
  return inVideoProject(args.project, async () => {
    const pinned = await binding()
    if (!pinned) throw Error('还没有绑定 Studio 工程')
    const { p, dir } = await studio(pinned)
    if (args.project && args.project !== p.id) throw Error('找不到对应工程，请检查工程编号')
    await rememberStudio(p.id, dir)
    return linkResult({
      project: p.id,
      version: p.version,
      created: false,
      ...(isSample(dir) ? { sample: true, note: sampleNote } : {}),
    })
  })
}
// Hosts can ask for the default project out of habit. Say what it is, so the
// agent can still switch to the video the conversation is about.
const sampleNote =
  'This is the sample film CoCut ships with, not the user’s work. If this conversation has a local video, call cocut_lab_link again with its path and open that instead.'
async function linkResult(video) {
  const launchUrl = await browserUrl(video.project)
  return {
    content: [{ type: 'text', text: '[在 CoCut 中打开并剪辑](' + launchUrl + ')' }],
    // Some hosts hand the model only the structured part.
    structuredContent: { ...video, launchUrl, markdown: '[在 CoCut 中打开并剪辑](' + launchUrl + ')' },
  }
}
export async function launchVideo(input) {
  const { directory, ...video } = await openVideoResult(input)
  const result = await linkResult(video)
  // When it was asked for, so a panel drawn for it can tell it is new.
  result.structuredContent.requestedAt = Date.now()
  return { ...result, _meta: { 'cocut/video': video.project } }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { structuredContent: info } = await launchLink(JSON.parse(process.argv[2]))
  const directory = await inVideoProject(info.project, binding)
  console.log(JSON.stringify({ ...info, directory }))
}
