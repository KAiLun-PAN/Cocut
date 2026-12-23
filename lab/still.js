import { encode, inputFlags } from '../lib/media.js'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { cropFrame } from './web/region.js'
import { fps } from './web/core.js'
import { cleanFrame } from './clean-frame.js'

// Studio renders are immutable within a version. Reuse recent frame reads and
// coalesce requests for the same frame without keeping the whole project alive.
const recent = new Map()
export async function still(ctx, frame, region) {
  const { p, files } = ctx
  if (!Number.isSafeInteger(frame) || frame < 0 || frame >= p.frames) throw Error('预览帧超出时间线')
  if (region !== undefined) {
    const { src } = await still(ctx, frame)
    return { src: cropFrame(createCanvas(1, 1), await loadImage(src), region) }
  }
  // A live revision may deliberately have no export. Its own cut list,
  // composited layers and graphics are the only valid source of a still.
  if (!p.render && (ctx.edit || p.edit)) return cleanFrame(ctx, frame, { captions: true })
  const src = files.get(p.render)?.src
  if (!src) throw Error('成片不可用')
  const rate = fps(p.rate)
  const key = JSON.stringify([src, p.version, rate, frame])
  const hit = recent.get(key)
  if (hit && hit.expires > Date.now()) return hit.result

  const result = decode(src, frame, rate)
  recent.delete(key)
  recent.set(key, { result, expires: Date.now() + 5000 })
  if (recent.size > 12) recent.delete(recent.keys().next().value)
  try {
    return await result
  } catch (e) {
    if (recent.get(key)?.result === result) recent.delete(key)
    throw e
  }
}

async function decode(src, frame, rate) {
  // Input seeking drops pictures strictly before the requested timestamp.
  // Seek between CFR samples to avoid rounding 1001-based frame periods up
  // by one microsecond and silently decoding the following picture.
  const seconds = Math.max(0, (frame - 0.25) / rate).toFixed(6)
  const edge = "'min(960,max(iw,ih))'"
  const scale = `scale=${edge}:${edge}:force_original_aspect_ratio=decrease:force_divisible_by=2`
  const chunks = []
  await encode(
    [
      ...inputFlags,
      '-threads',
      2,
      '-ss',
      seconds,
      '-i',
      src,
      '-map',
      '0:V:0',
      '-vf',
      scale,
      '-an',
      '-frames:v',
      1,
      '-q:v',
      2,
      '-vcodec',
      'mjpeg',
      '-f',
      'image2pipe',
      'pipe:1',
    ],
    { data: (chunk) => chunks.push(chunk), timeout: 10000 }
  )
  if (!chunks.length) throw Error('没有可用的成片预览帧')
  return { src: 'data:image/jpeg;base64,' + Buffer.concat(chunks).toString('base64') }
}
