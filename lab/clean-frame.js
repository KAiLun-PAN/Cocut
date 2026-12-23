import { encode, inputFlags } from '../lib/media.js'
import { layerGraph } from '../lib/layers.js'
import { filters } from '../lib/render.js'
import { fps } from './web/core.js'

// Use the same camera and overlay filters as export. Seek individual inputs so
// moving a caption near the end never requires decoding the whole timeline.
export async function cleanFrame({ p, files, edit = p.edit }, frame, { captions = false } = {}) {
  if (!Number.isSafeInteger(frame) || frame < 0 || frame >= p.frames) throw Error('预览帧超出时间线')
  if (!/^\d+(?:\/\d+)?$/.test(p.rate)) throw Error('无效帧率')
  const meta = { width: p.width, height: p.height, fps: fps(p.rate), audio: false }
  const active = p.clips.filter((c) => c.at <= frame && frame < c.at + c.frames)
  const primary = active.find((c) => c.track === 'v1')
  if (!primary) throw Error('此处没有主视频')
  const library = {
    get(id, revision) {
      const asset = p.assets.find((a) => a.id === id)
      const path = asset && files.get(asset.file)?.src
      if (!path || (revision != null && revision !== asset.revision)) throw Error('预览素材不可用')
      return { path, kind: asset.kind }
    },
  }
  const offset = (c) => (c.from ?? 0) + frame - c.at
  const layers = active
    .filter((c) => c.track === 'v2' || c.track === 'v3')
    .map((c) => {
      for (const k of ['scale', 'opacity', 'x', 'y']) {
        if (c[k] != null && !Number.isFinite(c[k])) throw Error('图层参数无效')
      }
      return { ...c, from: offset(c), at: 0, frames: 1 }
    })
  const zoom = active.find((c) => c.track === 'camera')?.metadata?.zoom
  const plan = {
    rate: p.rate,
    frames: 1,
    spans: [{ at: 0, from: 0, to: 1 }],
    layers,
    captions: edit?.captions || [],
    trackOrder: edit?.trackOrder ?? p.trackOrder,
    storyboard: { scenes: [], ...edit?.storyboard, shots: zoom > 1 ? [{ at: 0, frames: 1, zoom }] : [] },
  }
  const mix = layerGraph(filters(plan, meta), plan, meta, library, { frame, captions })
  const edge = Math.min(960, Math.max(p.width, p.height))
  const size = `scale=${edge}:${edge}:force_original_aspect_ratio=decrease:force_divisible_by=2`
  const graph = `${mix.graph};${mix.video}${size}[out]`
  const parts = []
  await encode(
    [
      ...inputFlags,
      '-threads',
      2,
      '-ss',
      Math.max(0, offset(primary) - 0.25) / meta.fps,
      '-t',
      3 / meta.fps,
      '-i',
      library.get(primary.asset, primary.revision).path,
      ...mix.args,
      '-filter_complex',
      graph,
      '-map',
      '[out]',
      '-frames:v',
      1,
      '-an',
      '-q:v',
      2,
      '-f',
      'image2pipe',
      '-vcodec',
      'mjpeg',
      'pipe:1',
    ],
    { input: mix.input, data: (chunk) => parts.push(chunk), timeout: 10000 }
  )
  if (!parts.length) throw Error('没有可用的预览帧')
  return { src: 'data:image/jpeg;base64,' + Buffer.concat(parts).toString('base64') }
}
