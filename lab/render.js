import { join } from 'node:path'
import { Readable } from 'node:stream'
import { createCanvas } from '@napi-rs/canvas'
import { encode, inspect } from '../lib/media.js'
import { visible, textLayer } from './web/paint.js'
import { fps, find } from './web/core.js'
// One pipe carries stacked RGBA strips. Consecutive text tracks share a
// strip, but a picture between them requires two independent overlays.
function* titles(p, groups) {
  const { width: w, height: h } = p,
    canvas = createCanvas(w, h),
    ctx = canvas.getContext('2d')
  const cache = groups.map(() => ({}))
  for (let i = 0; i < p.frames; i++) {
    for (const [index, labels] of groups.entries()) {
      const active = labels.filter((c) => c.at <= i && c.at + c.frames > i)
      const key = JSON.stringify(active.map((c) => c.id))
      if (key !== cache[index].key) {
        ctx.clearRect(0, 0, w, h)
        for (const c of active) textLayer(ctx, c, w, h)
        cache[index] = { key, pixels: Buffer.from(canvas.data()) }
      }
      yield cache[index].pixels
    }
  }
}
export async function render(p, root, dest) {
  const { width: w, height: h, frames, rate } = p,
    F = fps(rate),
    duration = frames / F
  const args = ['-filter_complex_threads', 2],
    mix = [],
    groups = []
  const graph = [`color=black:s=${w}x${h}:r=${rate}:d=${duration},format=yuv420p[v0]`]
  let labels,
    n = 0,
    last = 'v0'
  for (const c of visible(p)) {
    if (!c.asset) {
      if (!labels) {
        const index = groups.length
        labels = []
        groups.push(labels)
        graph.push(`[${last}][text${index}]overlay=0:0:shortest=1[titled${index}]`)
        last = 'titled' + index
      }
      labels.push(c)
      continue
    }
    const m = find(p.assets, c.asset),
      file = join(root, 'media', m.file),
      i = n++
    const d = c.frames / F
    args.push('-threads', 1, '-protocol_whitelist', 'file,pipe')
    if (m.kind === 'image') args.push('-loop', 1, '-framerate', rate)
    else args.push('-ss', c.from / F)
    args.push('-t', d, '-i', file)
    if (m.kind !== 'audio') {
      labels = null
      const scale = c.scale ?? 1,
        x = c.x ?? 0.5,
        y = c.y ?? 0.5
      graph.push(
        `[${i}:v]fps=${rate},scale=${Math.round(w * scale)}:${Math.round(h * scale)}:force_original_aspect_ratio=decrease,setsar=1,format=yuva420p,colorchannelmixer=aa=${c.opacity ?? 1},setpts=N+${c.at}[pic${i}]`
      )
      graph.push(
        `[${last}][pic${i}]overlay=x=(W-w)*${x}:y=(H-h)*${y}:eof_action=pass:enable='between(t,${(c.at - 0.5) / F},${(c.at + c.frames - 0.5) / F})'[v${n}]`
      )
      last = 'v' + n
    }
    if (m.kind === 'audio' || m.audio) {
      const delay = Math.round((c.at * 48000) / F)
      graph.push(
        `[${i}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=end_sample=${Math.round(d * 48000)},asetpts=N/SR/TB,volume=${c.gain ?? 1},adelay=${delay}S|${delay}S[s${i}]`
      )
      mix.push('[s' + i + ']')
    }
  }
  let input
  if (groups.length) {
    args.push(
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-s',
      w + 'x' + h * groups.length,
      '-r',
      rate,
      '-i',
      'pipe:0'
    )
    if (groups.length === 1) graph.unshift(`[${n}:v]null[text0]`)
    else
      graph.unshift(
        `[${n}:v]split=${groups.length}` + groups.map((_, i) => `[strip${i}]`).join(''),
        ...groups.map((_, i) => `[strip${i}]crop=${w}:${h}:0:${i * h}[text${i}]`)
      )
    input = Readable.from(titles(p, groups), { objectMode: false })
  }
  if (mix.length)
    graph.push(
      mix.join('') +
        'amix=inputs=' +
        mix.length +
        ':duration=longest:normalize=0,apad,atrim=duration=' +
        duration +
        '[audio]'
    )
  args.push('-filter_complex', graph.join(';'), '-map', '[' + last + ']')
  if (mix.length) args.push('-map', '[audio]', '-c:a', 'aac')
  args.push(
    '-t',
    duration,
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-preset',
    'veryfast',
    '-crf',
    19,
    '-movflags',
    '+faststart',
    dest
  )
  await encode(args, { input })
  const info = await inspect(dest)
  if (info.frames !== frames) throw Error('导出帧数不符 ' + info.frames + '/' + frames)
  return info
}
