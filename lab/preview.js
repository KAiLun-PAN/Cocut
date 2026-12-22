import { assetFlags } from '../lib/library.js'
import { basename, dirname, join, extname } from 'node:path'
import { copyFile, mkdir, open, rename, rm, stat, lstat } from 'node:fs/promises'
import { randomUUID, createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { encode } from '../lib/media.js'
import { request, root } from './bridge.js'

const jobs = new Map()
const block = 384 * 1024
const types = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.m4a': 'audio/mp4',
}
async function labFile(name) {
  const { p } = await request('state')
  const asset = p.assets.find((m) => m.file === name)
  const poster = p.assets.some((m) => m.poster === name) || p.clips.some((c) => c.poster === name)
  if ((!asset && !poster) || !name || basename(name) !== name) throw Error('未知素材')
  const src = join(root, 'media', name)
  const info = await lstat(src)
  if (!info.isFile()) throw Error('素材不可用')
  return { src, kind: poster ? 'image' : asset.kind }
}
async function previewFile(name, bound) {
  const item = bound ? bound.files.get(name) : await labFile(name)
  if (!item || basename(name) !== name) throw Error('未知素材')
  const { src, kind } = item
  const info = await lstat(src)
  if (!info.isFile()) throw Error('素材不可用')
  if (kind === 'image') {
    if (!types[extname(name).toLowerCase()]?.startsWith('image/')) throw Error('图片格式不支持')
    return src
  }
  const video = kind === 'video'
  const dir = join(bound?.cache || root, 'previews')
  const ext = video ? '.mp4' : '.m4a'
  const landscape = video && name === bound?.p?.render && bound.p.width > bound.p.height
  let dest = join(dir, name + (landscape ? '-wide-' : '-') + Math.trunc(info.mtimeMs) + ext)
  // Restored versions have new filenames but identical exports. Reuse only
  // byte-identical proxies within this project, never an older edit by ID.
  if (video && bound && name === bound.p.render) {
    const key = info.size + ':' + info.mtimeMs
    if (item.proxyKey !== key) {
      const hash = createHash('sha256')
      for await (const chunk of createReadStream(src)) hash.update(chunk)
      item.digest = hash.digest('hex')
      item.proxyKey = key
    }
    const shared = join(
      dirname(bound.cache),
      'previews',
      item.digest + (landscape ? '-wide' : '-tall') + ext
    )
    if (await stat(shared).catch(() => null)) return shared
    if (await stat(dest).catch(() => null)) {
      await mkdir(dirname(shared), { recursive: true })
      const existing = join(dirname(shared), randomUUID() + ext)
      try {
        await copyFile(dest, existing)
        await rename(existing, shared)
      } finally {
        await rm(existing, { force: true })
      }
      return shared
    }
    dest = shared
  }
  if (await stat(dest).catch(() => null)) return dest
  await mkdir(dirname(dest), { recursive: true })
  const tmp = join(dirname(dest), randomUUID() + ext)
  try {
    await encode([
      ...assetFlags,
      '-threads',
      '2',
      '-i',
      src,
      ...(video
        ? [
            '-vf',
            (landscape ? 'scale=960:540' : 'scale=360:640') +
              ':force_original_aspect_ratio=decrease:force_divisible_by=2',
            '-pix_fmt',
            'yuv420p',
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-crf',
            '26',
            '-threads',
            '2',
          ]
        : ['-vn']),
      '-c:a',
      'aac',
      '-b:a',
      '96k',
      '-movflags',
      '+faststart',
      tmp,
    ])
    await rename(tmp, dest)
    return dest
  } finally {
    await rm(tmp, { force: true })
  }
}
export async function preview(name, index, bound) {
  const key = JSON.stringify([bound?.cache, name])
  if (!Number.isSafeInteger(index) || index < 0) throw Error('无效分块')
  if (!jobs.has(key))
    jobs.set(
      key,
      previewFile(name, bound).finally(() => jobs.delete(key))
    )
  const path = await jobs.get(key)
  const file = await open(path)
  try {
    const { size } = await file.stat()
    const offset = index * block
    if (offset >= size) throw Error('无效分块')
    const buf = Buffer.alloc(Math.min(block, size - offset))
    const { bytesRead } = await file.read(buf, 0, buf.length, offset)
    if (bytesRead !== buf.length) throw Error('素材读取失败')
    return {
      mime: types[extname(path).toLowerCase()],
      count: Math.ceil(size / block),
      data: buf.toString('base64'),
    }
  } finally {
    await file.close()
  }
}
