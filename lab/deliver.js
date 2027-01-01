// Turn the verified master into the file the person asked for: another
// format, a smaller frame, or the sharpest picture that fits a size limit.
// The master itself is never changed.
import { join } from 'node:path'
import { stat } from 'node:fs/promises'
import { z } from 'zod'
import { encode, inspect } from '../lib/media.js'
import { deliveryFormats, deliveryPlan } from './web/core.js'

export const deliveryOptions = {
  format: z.enum(Object.keys(deliveryFormats)).optional(),
  quality: z.enum(['high', 'balanced', 'small']).optional(),
  maxSizeMB: z.number().min(1).max(200000).optional(),
  maxHeight: z.number().int().min(144).max(4320).optional(),
}
// What the master is, for the plan. Its size decides whether it can go out as it is.
export async function describe(master, signal) {
  const [meta, file] = await Promise.all([inspect(master, signal), stat(master)])
  return {
    seconds: meta.duration,
    width: meta.width,
    height: meta.height,
    fps: meta.fps,
    audio: !!meta.audio,
    bytes: file.size,
  }
}

const video = {
  h264: (kbps, plan) =>
    kbps
      ? [
          ...['-c:v', 'libx264', '-preset', 'slow', '-b:v', kbps + 'k'],
          ...['-maxrate', Math.round(kbps * 1.45) + 'k', '-bufsize', kbps * 2 + 'k'],
        ]
      : ['-c:v', 'libx264', '-preset', 'slow', '-crf', plan.crf],
  hevc: (kbps, plan) =>
    kbps
      ? ['-c:v', 'libx265', '-preset', 'medium', '-b:v', kbps + 'k', '-tag:v', 'hvc1']
      : ['-c:v', 'libx265', '-preset', 'medium', '-crf', plan.crf, '-tag:v', 'hvc1'],
  vp9: (kbps, plan) =>
    kbps
      ? [
          ...['-c:v', 'libvpx-vp9', '-b:v', kbps + 'k', '-minrate', Math.round(kbps / 2) + 'k'],
          ...['-maxrate', Math.round(kbps * 1.45) + 'k', '-deadline', 'good', '-cpu-used', 2, '-row-mt', 1],
        ]
      : [
          ...['-c:v', 'libvpx-vp9', '-b:v', 0, '-crf', plan.crf],
          ...['-deadline', 'good', '-cpu-used', 2, '-row-mt', 1],
        ],
}
const audio = {
  mp4: (kbps) => ['-c:a', 'aac', '-b:a', kbps + 'k'],
  hevc: (kbps) => ['-c:a', 'aac', '-b:a', kbps + 'k'],
  webm: (kbps) => ['-c:a', 'libopus', '-b:a', kbps + 'k'],
}
// libx265 keeps its first pass in its own parameter, not in FFmpeg's flag.
const pass = (codec, n, log) =>
  codec === 'hevc'
    ? ['-x265-params', 'log-level=error:pass=' + n + ':stats=' + log]
    : ['-pass', n, '-passlogfile', log]

// Run FFmpeg and report how far through the film it is, within [from, to].
async function step(args, { cwd, signal, seconds, progress, from, to }) {
  let buf = ''
  await encode([...args.slice(0, -1), '-progress', 'pipe:1', args.at(-1)], {
    cwd,
    signal,
    timeout: 6 * 3600000,
    data: (chunk) => {
      buf += chunk.toString()
      const lines = buf.split('\n')
      buf = lines.pop()
      for (const line of lines)
        if (line.startsWith('out_time_ms=')) {
          const done = Number(line.slice(12)) / 1e6 / seconds
          if (done >= 0) progress?.(from + (to - from) * Math.min(1, done))
        }
    },
  })
}

// Writes the delivery into dir and returns { file, plan, bytes }.
export async function deliver(master, dir, options, { signal, progress } = {}) {
  const media = await describe(master, signal)
  const plan = deliveryPlan(media, options)
  const kind = deliveryFormats[plan.format]
  if (plan.copy) return { file: master, plan, bytes: media.bytes, media }
  const out = 'delivery.' + plan.ext
  const file = join(dir, out)
  const input = ['-i', master]
  const scale =
    plan.height && (plan.height !== media.height || plan.width !== media.width)
      ? 'scale=' + plan.width + ':' + plan.height + ':flags=lanczos'
      : null
  const run = (args, from, to) =>
    step(args, { cwd: dir, signal, seconds: media.seconds, progress, from, to })
  const size = async () => (await stat(file)).size
  if (!kind.video) {
    const codec =
      plan.format === 'wav' ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'libmp3lame', '-b:a', plan.audioKbps + 'k']
    await run([...input, '-vn', ...codec, out], 0, 1)
  } else if (plan.mode === 'gif') {
    // One palette for the whole film keeps colours steady from frame to frame.
    const limit = options.maxSizeMB && options.maxSizeMB * 1024 * 1024
    for (const [i, attempt] of plan.tries.entries()) {
      const look =
        'fps=' + attempt.fps + ',scale=' + attempt.width + ':' + attempt.height + ':flags=lanczos'
      const graph =
        look + ',split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5'
      const from = i / plan.tries.length
      await run([...input, '-an', '-filter_complex', graph, out], from, from + 1 / plan.tries.length)
      Object.assign(plan, attempt)
      // A GIF's size cannot be set ahead. Step the frame down until it fits.
      if (!limit || (await size()) <= limit) break
    }
    if (limit) plan.fits = (await size()) <= limit
  } else if (plan.mode === 'prores') {
    const codec = ['-c:v', 'prores_ks', '-profile:v', plan.profile, '-pix_fmt', 'yuv422p10le']
    const sound = media.audio ? ['-c:a', 'pcm_s16le'] : ['-an']
    await run([...input, ...(scale ? ['-vf', scale] : []), ...codec, ...sound, out], 0, 1)
  } else {
    const picture = [...(scale ? ['-vf', scale] : []), '-pix_fmt', 'yuv420p']
    const sound = media.audio ? audio[plan.format](plan.audioKbps) : ['-an']
    const finish = plan.ext === 'mp4' ? ['-movflags', '+faststart'] : []
    if (plan.mode === 'crf')
      await run([...input, ...picture, ...video[kind.video](0, plan), ...sound, ...finish, out], 0, 1)
    else {
      // Two passes put the bits where the picture needs them, which is what
      // makes a fixed size look its best.
      // The first pass goes through the same container as the second, so
      // both see the same frames. Its picture is thrown away.
      const first = (kbps) =>
        run(
          [
            ...input,
            ...picture,
            ...video[kind.video](kbps, plan),
            ...pass(kind.video, 1, 'pass'),
            '-an',
            'first.' + plan.ext,
          ],
          0,
          0.45
        )
      const second = (kbps, from) =>
        run(
          [
            ...input,
            ...picture,
            ...video[kind.video](kbps, plan),
            ...pass(kind.video, 2, 'pass'),
            ...sound,
            ...finish,
            out,
          ],
          from,
          1
        )
      await first(plan.videoKbps)
      await second(plan.videoKbps, 0.45)
      // Encoders overshoot a little on busy footage. The limit is a promise.
      for (let again = 0; again < 2 && (await size()) > plan.maxBytes; again++) {
        plan.videoKbps = Math.max(30, Math.floor(plan.videoKbps * (plan.maxBytes / (await size())) * 0.97))
        await second(plan.videoKbps, 0.9)
      }
      plan.fits = plan.fits && (await size()) <= plan.maxBytes
    }
  }
  return { file, plan, bytes: await size(), media }
}
// A line the person can read: what they got and whether the limit held.
export function summary({ plan, bytes }, options = {}) {
  const mb = bytes / 1024 / 1024
  return {
    format: plan.format,
    ext: plan.ext,
    label: deliveryFormats[plan.format].label,
    ...(plan.height ? { width: plan.width, height: plan.height } : {}),
    ...(plan.mode === 'gif' ? { fps: plan.fps } : {}),
    ...(plan.name ? { profile: plan.name } : {}),
    megabytes: Math.round(mb * 100) / 100,
    ...(options.maxSizeMB ? { maxSizeMB: options.maxSizeMB, withinLimit: mb <= options.maxSizeMB } : {}),
    original: !!plan.copy,
    // Too few bits for a clean picture even at the smallest frame.
    ...(plan.fits === false ? { strained: true } : {}),
  }
}
