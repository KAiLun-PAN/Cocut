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
  rename,
  rm,
  rmdir,
  stat,
} from 'node:fs/promises'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { plan } from '../lib/edit.js'
import { encode, inputFlags, inspect, sound } from '../lib/media.js'
import { editSchema } from '../lib/options.js'
import { blenderInput, home, save, studio, studioScope } from './studio.js'
import { fingerprint } from './writeback.js'

const root = join(home, 'video-results')
const projectId = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
export const videoRoute = z.string().regex(/^\/video\/[a-f0-9-]{36}$/)
const location = (id) => join(root, id, '.cocut', id)
export const videoInput = z
  .object({
    path: z.string().min(1).max(4096).optional(),
    name: z.string().trim().min(1).max(256).optional(),
    blender: blenderInput.optional(),
    project: projectId.optional(),
  })
  .strict()
  .refine(({ project, path, name, blender }) => (project ? !path && !name && !blender : !!path), {
    message: '请提供本地视频路径，或仅用 project 打开已有视频工程',
  })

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

// Opaque project IDs, never a path from an iframe. Only the current RPC
// sees this binding. Background polls and other open tabs remain independent.
export async function inVideoProject(id, run, required = false) {
  if (!required && !projectId.safeParse(id).success) return run()
  const dir = await knownDirectory(id)
  if (!dir) throw Error('找不到此视频工程，请重新打开本地视频')
  return studioScope.run(dir, run)
}

async function createDraft(stage, id, path, name, blender) {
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
  const sidecar = { schema: 1, path, ...(blender ? { blender: mapping(blender, meta.fps) } : {}) }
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
async function attachBlender(dir, blender) {
  const lock = join(dir, '.link-blender')
  await mkdir(lock)
  try {
    const { videoResult } = await studio()
    if (!videoResult || videoResult.blender) throw Error('视频工程来源已变化，请重新打开')
    await save(join(dir, 'video-result.json'), { ...videoResult, blender })
  } finally {
    await rmdir(lock)
  }
}

// A stored snapshot remains editable if the external render has been replaced.
// Don't direct a follow-up edit to stale or missing source files.
export async function sourceStatus(id, { path, blender }) {
  const current = await identity(path).catch(() => null)
  const sourceStatus = !current ? 'offline' : current === id ? 'online' : 'changed'
  if (!blender) return { sourceStatus }
  const online = await localFile(blender.path, 'Blender').catch(() => null)
  return { sourceStatus, blenderStatus: online === blender.path ? 'online' : 'offline' }
}

export async function openVideoResult(input) {
  const { path: file, project, name, blender } = videoInput.parse(input)
  const path = file && (await localFile(file, '视频'))
  if (blender) {
    blender.path = await localFile(blender.path, 'Blender')
    if (!/\.blend$/i.test(blender.path)) throw Error('Blender 源文件扩展名应为 .blend')
  }
  const id = project || (await identity(path))
  let created = false
  if (path && !(await knownDirectory(id))) {
    await mkdir(root, { recursive: true, mode: 0o700 })
    if (!(await lstat(root)).isDirectory()) throw Error('视频工程根目录不可用')
    const stage = await mkdtemp(join(root, '.import-'))
    try {
      await createDraft(stage, id, path, name, blender)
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
      if (blender) {
        const requested = mapping(blender, analysis.meta.fps)
        if (!videoResult.blender) await attachBlender(dir, requested)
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
        ...(await sourceStatus(id, { path: videoResult.path, blender: blender || videoResult.blender })),
        launchUrl:
          'codex://plugins/cocut-lab@cocut-lab-local/app/cocut_lab_open?path=' +
          encodeURIComponent('/video/' + id),
      }
    },
    true
  )
}

export async function launchVideo(input) {
  const { directory, ...video } = await openVideoResult(input)
  return {
    content: [{ type: 'text', text: '[在 CoCut Lab 中打开并剪辑](' + video.launchUrl + ')' }],
    structuredContent: video,
    _meta: { 'cocut/video': video.project },
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  console.log(JSON.stringify(await openVideoResult(JSON.parse(process.argv[2]))))
