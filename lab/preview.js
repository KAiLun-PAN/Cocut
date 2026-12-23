import { assetFlags } from '../lib/library.js'
import { basename, dirname, join, extname } from 'node:path'
import { mkdir, open, rename, rm, stat, lstat } from 'node:fs/promises'
import { randomUUID, createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { encode, probe, run } from '../lib/media.js'
import { request, root } from './bridge.js'

const jobs = new Map()
const block = 384 * 1024
const types = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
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
// Probe each immutable source once, including repeated HTTP range requests.
const formats = new Map()
async function inspectSource(src, identity) {
  if (!formats.has(identity)) {
    const result = run(
      probe,
      [
        '-v',
        'error',
        ...assetFlags,
        '-show_entries',
        'stream=codec_type,codec_name,pix_fmt,width,height:stream_disposition=attached_pic:stream_tags=alpha_mode',
        '-of',
        'json',
        src,
      ],
      { timeout: 15000 }
    )
      .then((json) => {
        const { streams } = JSON.parse(json)
        const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
        const audio = streams.find((s) => s.codec_type === 'audio')
        const alpha =
          !!video &&
          (/^(argb|abgr|rgba|bgra|yuva|gbrap|ayuv|ya[0-9])/.test(video.pix_fmt) ||
            video.tags?.alpha_mode === '1' ||
            video.tags?.ALPHA_MODE === '1')
        return { video, audio, alpha }
      })
      .catch((e) => {
        formats.delete(identity)
        throw e
      })
    formats.set(identity, result)
    if (formats.size > 256) formats.delete(formats.keys().next().value)
  }
  return formats.get(identity)
}
function playable(ext, kind, { video, audio, alpha }) {
  if (kind === 'audio')
    return (
      !!audio &&
      ((ext === '.m4a' && audio.codec_name === 'aac') ||
        (ext === '.mp3' && audio.codec_name === 'mp3') ||
        (ext === '.wav' && /^pcm_(s16le|s24le|f32le|u8)$/.test(audio.codec_name)) ||
        (ext === '.flac' && audio.codec_name === 'flac') ||
        (ext === '.ogg' && ['vorbis', 'opus'].includes(audio.codec_name)))
    )
  if (!video) return false
  if (ext === '.webm')
    return (
      ['vp8', 'vp9'].includes(video.codec_name) && (!audio || ['vorbis', 'opus'].includes(audio.codec_name))
    )
  return (
    ['.mp4', '.m4v'].includes(ext) &&
    video.codec_name === 'h264' &&
    !alpha &&
    /^yuvj?(420|422|444)p$/.test(video.pix_fmt) &&
    (!audio || ['aac', 'mp3'].includes(audio.codec_name))
  )
}

// Keep range-capable browser playback on the original whenever possible. Only
// the chunk transport needs a compact proxy for large browser-native sources.
export async function previewPath(name, bound, { chunked = false } = {}) {
  if (!name || typeof name !== 'string' || basename(name) !== name) throw Error('未知素材')
  const item = bound ? bound.files.get(name) : await labFile(name)
  if (!item || !['video', 'audio', 'image'].includes(item.kind)) throw Error('未知素材')
  const { kind } = item
  const src = item.ensure ? await item.ensure() : item.src
  const info = await lstat(src)
  if (!info.isFile()) throw Error('素材不可用')
  const ext = extname(src).toLowerCase()
  const mime = types[ext]
  if (kind === 'image') {
    if (!mime?.startsWith('image/')) throw Error('图片格式不支持')
    return { path: src, mime }
  }
  const identity = createHash('sha256')
    .update(JSON.stringify([src, info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs, kind]))
    .digest('hex')
  const media = await inspectSource(src, identity)
  if ((!chunked || info.size <= block) && playable(ext, kind, media)) return { path: src, mime }
  const dir = join(bound ? dirname(bound.cache) : root, 'previews')
  const key = join(dir, identity)
  if (!jobs.has(key))
    jobs.set(
      key,
      transcode(dir, item, src, identity, media, name === bound?.p?.render).finally(() => jobs.delete(key))
    )
  const path = await jobs.get(key)
  return { path, mime: types[extname(path)] }
}

async function transcode(dir, item, src, identity, { video, audio, alpha }, render) {
  const { kind } = item
  const picture = kind === 'video'
  if (picture ? !video : !audio) throw Error('素材缺少可用的音视频流')
  const transparent = picture && alpha
  const ext = transparent ? '.webm' : picture ? '.mp4' : '.m4a'
  // Restored exports have different paths. Preserve existing byte-identical
  // render proxies, but never hash an entire raw recording on every edit.
  let target = identity
  if (render) {
    if (item.proxyKey !== identity) {
      const hash = createHash('sha256')
      for await (const chunk of createReadStream(src)) hash.update(chunk)
      item.digest = hash.digest('hex')
      item.proxyKey = identity
    }
    target = item.digest + (video.width > video.height ? '-wide' : '-tall')
  }
  const dest = join(dir, target + ext)
  if ((await stat(dest).catch(() => null))?.isFile()) return dest
  await mkdir(dir, { recursive: true })
  const tmp = join(dir, randomUUID() + ext)
  const edge = "'min(960,max(iw,ih))'"
  const size = `scale=${edge}:${edge}:force_original_aspect_ratio=decrease:force_divisible_by=2`
  const args = [...assetFlags, '-threads', 2]
  if (transparent && video.codec_name === 'vp9') args.push('-c:v', 'libvpx-vp9')
  args.push('-i', src)
  if (picture) {
    args.push('-map', '0:V:0', '-vf', size, '-threads', 2, '-g', 30)
    if (transparent) {
      // QTRLE and ProRes artwork must retain actual transparency in Chromium.
      args.push(
        '-pix_fmt',
        'yuva420p',
        '-c:v',
        'libvpx-vp9',
        '-row-mt',
        1,
        '-deadline',
        'realtime',
        '-cpu-used',
        5,
        '-crf',
        28,
        '-b:v',
        0,
        '-auto-alt-ref',
        0
      )
    } else {
      args.push(
        '-pix_fmt',
        'yuv420p',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        26,
        '-maxrate',
        '850k',
        '-bufsize',
        '1700k'
      )
    }
  }
  if (audio) args.push('-map', '0:a:0', '-c:a', transparent ? 'libopus' : 'aac', '-b:a', '96k', '-ac', 2)
  if (!transparent) args.push('-movflags', '+faststart')
  try {
    await encode([...args, tmp])
    await rename(tmp, dest)
    return dest
  } finally {
    await rm(tmp, { force: true })
  }
}
export async function preview(name, index, bound) {
  if (!Number.isSafeInteger(index) || index < 0) throw Error('无效分块')
  const { path, mime } = await previewPath(name, bound, { chunked: true })
  const file = await open(path)
  try {
    const { size } = await file.stat()
    const offset = index * block
    if (offset >= size) throw Error('无效分块')
    const buf = Buffer.alloc(Math.min(block, size - offset))
    const { bytesRead } = await file.read(buf, 0, buf.length, offset)
    if (bytesRead !== buf.length) throw Error('素材读取失败')
    return {
      mime,
      count: Math.ceil(size / block),
      data: buf.toString('base64'),
    }
  } finally {
    await file.close()
  }
}
