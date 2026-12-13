// Fallback for chat clients that accept pasted files, but do not implement
// MCP App attachments. Only a local, explicit Copy action calls this module.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { encode } from './media.js'
import { assetFlags } from './library.js'
import { timeLabel } from '../public/references.js'

export const maxPictures = 16
export function canCopyFiles() {
  if (!['darwin', 'win32'].includes(process.platform) && !process.env.DISPLAY) return false
  try {
    import.meta.resolve('@crosscopy/clipboard')
    return true
  } catch {
    return false
  }
}
const changed = '选区已更新，请重新复制'
const unavailable = '当前系统不支持复制多张图片，选区仍可通过可剪读取'
const pad = (i) => String(i).padStart(2, '0')

// Never pass through a source path or an original file, even for JPEGs.
// A clip preview uses the middle frame of the selected source range, not
// the first frame of the whole asset or an unrelated composite layer.
async function still(job, ref, signal) {
  const { fps, duration } = job.p.analysis.meta
  const item = ref.asset === 'main' ? job.source : job.library.get(ref.asset, ref.mediaRevision)
  if (!item.path) throw Error('请等所选素材生成完成')
  if (item.kind === 'audio') return loadImage(item.thumb)
  const frame =
    ref.from == null
      ? Math.floor(Math.min(2, (item.duration ?? duration) / 4) * fps)
      : ref.from + Math.floor((ref.frames - 1) / 2)
  const chunks = []
  await encode(
    [
      ...(item.kind === 'image' ? [] : ['-ss', String(frame / fps)]),
      ...assetFlags,
      '-i',
      item.path,
      '-map',
      '0:V:0',
      '-frames:v',
      1,
      '-vf',
      'scale=896:896:force_original_aspect_ratio=decrease,setsar=1',
      '-q:v',
      3,
      '-f',
      'image2pipe',
      '-vcodec',
      'mjpeg',
      'pipe:1',
    ],
    { signal, timeout: 15000, data: (part) => chunks.push(part) }
  )
  if (!chunks.length) throw Error('未能读取片段画面')
  return loadImage(Buffer.concat(chunks))
}
async function picture(job, group, ref, i, signal) {
  const ordinal = pad(i + 1)
  if (ref.capture) {
    const file = group.images?.find((item) => item.capture === ref.capture)
    if (!file) throw Error('截图已过期，请重新框选')
    return {
      name: ordinal + '-crop-' + ref.area + (ref.at == null ? '' : '-' + ref.at + 'f') + '.jpg',
      bytes: Buffer.from(file.data, 'base64'),
    }
  }
  const { fps, rate } = job.p.analysis.meta
  const track = ref.decision ? 'CUT' : ref.original ? 'SOURCE' : ref.track?.toUpperCase() || 'ASSET'
  const at = ref.at ?? ref.from
  const end = at == null ? undefined : at + ref.frames
  const range = at == null ? '' : at + '-' + end + 'f'
  const title =
    ref.clip ||
    ref.decision ||
    (ref.cue != null ? '#' + ref.cue : ref.asset === 'main' ? 'Main' : ref.asset.slice(0, 8))
  const timing = at == null ? '' : timeLabel(at, fps) + ' – ' + timeLabel(end, fps)
  const media = ref.cue == null ? await still(job, ref, signal) : null
  // A draft may contain edited text that was never sent to the server.
  // In that case only the cue number and time range are safe to label.
  const caption =
    media || ref.unsaved
      ? null
      : (ref.original ? job.p.analysis.cues : job.p.edit?.captions)?.find(
          (c) => c.id === ref.cue && Math.round(c.start * fps) === at
        )?.text
  const width = media ? Math.max(480, media.width) : 820,
    height = media ? media.height : 258
  const canvas = createCanvas(width, height + 88)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#121317'
  ctx.fillRect(0, 0, width, height + 88)
  if (media) ctx.drawImage(media, (width - media.width) / 2, 0)
  else {
    ctx.fillStyle = '#24252b'
    ctx.fillRect(0, 0, width, height)
    ctx.fillStyle = '#fff'
    ctx.textAlign = 'center'
    ctx.font = 'bold 36px sans-serif'
    ctx.fillText(caption?.slice(0, 96) || 'T  ' + title, width / 2, height / 2 + 10, width - 72)
    ctx.textAlign = 'left'
  }
  ctx.fillStyle = '#f5f6fa'
  ctx.font = 'bold 23px sans-serif'
  ctx.fillText(ordinal + '   ' + track + '   ' + timing, 20, height + 35, width - 40)
  ctx.fillStyle = '#b9bfce'
  ctx.font = '18px monospace'
  ctx.fillText(
    ['Cocut', title, range, rate + ' fps'].filter(Boolean).join('   '),
    20,
    height + 66,
    width - 40
  )
  return {
    name: [ordinal, track, range].filter(Boolean).join('-') + '.jpg',
    bytes: canvas.toBuffer('image/jpeg', 90),
  }
}

async function writer() {
  try {
    const module = await import('@crosscopy/clipboard')
    const write = module.setFiles || module.default?.setFiles
    if (typeof write === 'function') return write
  } catch {}
  throw Error(unavailable)
}

// One short-lived private directory per batch. The last successful batch
// remains pasteable if a subsequent copy fails. Never read the clipboard.
export function referenceImages({ getWriter = writer, signal, ttl = 600000 } = {}) {
  let previous,
    busy = false
  function discard(batch) {
    if (!batch) return
    clearTimeout(batch.timer)
    if (batch === previous) previous = undefined
    return rm(batch.dir, { recursive: true, force: true }).catch(() => {})
  }
  signal?.addEventListener('abort', () => discard(previous), { once: true })
  return async (job, owner, current) => {
    if (!owner?.refs.length || owner.refs.length > maxPictures)
      throw Error('请选 1 至 ' + maxPictures + ' 项复制为图片')
    if (busy) throw Error('正在准备上一次复制')
    busy = true
    let batch
    const check = () => {
      if (signal?.aborted || job.status === 'working' || current() !== owner) throw Error(changed)
    }
    try {
      check()
      const write = await getWriter()
      batch = { dir: await mkdtemp(join(tmpdir(), 'cocut-refs-')) }
      const files = []
      for (const [i, ref] of owner.refs.entries()) {
        check()
        const { name, bytes } = await picture(job, owner, ref, i, signal).catch(() => {
          throw Error('无法生成第 ' + (i + 1) + ' 项预览，请检查素材和选区')
        })
        const file = join(batch.dir, name)
        await writeFile(file, bytes, { flag: 'wx', mode: 0o600 })
        files.push(file)
      }
      check()
      try {
        await write(files)
      } catch {
        throw Error(unavailable)
      }
      discard(previous)
      previous = batch
      batch.timer = setTimeout(discard, ttl, batch).unref()
      if (signal?.aborted) discard(batch)
      return { count: files.length }
    } catch (e) {
      await discard(batch)
      throw e
    } finally {
      busy = false
    }
  }
}
