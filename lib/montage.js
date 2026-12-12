// A reel is a reversible intermediate for unrelated formats and frame rates.
// Source order tells the story. Rank whole windows, not single high-motion frames.
import { basename, join, resolve } from 'node:path'
import { mkdir, mkdtemp, writeFile, rm, rename } from 'node:fs/promises'
import { z } from 'zod'
import { inspect, frames, encode, inputFlags, sound } from './media.js'
import { bedOptions } from '../public/soundtrack.js'
const fps = 30
export const montageFields = {
  target: z.number().min(1).max(300).default(18),
  music: z.enum(['off', 'soul', 'talk', 'scenic']).default('scenic'),
  aspect: z.enum(['auto', 'landscape', 'portrait', 'square']).default('auto'),
}
const choice = z.object(montageFields).strict()
const media = z
  .array(
    z.object({
      path: z.string().min(1),
      name: z.string().min(1).max(300).optional(),
    })
  )
  .min(2)
  .max(24)
export function montageSource(files, settings = {}) {
  const inputs = media.parse(files.map((f) => (typeof f === 'string' ? { path: resolve(f) } : f)))
  const config = choice.parse(settings)
  return {
    name: '集锦 · ' + inputs.length + ' 个镜头',
    playlist: { inputs, ...config },
    options: { mode: 'manual', music: config.music, voice: 'keep' },
  }
}
const total = (arr) => arr.reduce((a, b) => a + b, 0)
const clamp = (x, a, b) => Math.min(b, Math.max(a, x))

// Maintain exact output length, even when a short source cannot fill a beat.
// Opening, detail, and closing shots have different weights. Quantize absolute
// boundaries to avoid rounding drift when the beat is not an integer frame.
export function lengths(capacity, target, bpm) {
  const max = capacity.map((n) => Math.floor(n * fps + 1e-4))
  if (max.some((x) => x < 15)) throw Error('集锦需要每段视频至少半秒')
  const length = Math.min(total(max), Math.round(target * fps))
  const minimum = max.map((n) => Math.min(n, 24))
  if (total(minimum) > length) throw Error('目标时长太短，每个镜头至少留 0.8 秒，或减少素材')
  const weights = max.map((_, i) =>
    i === 0 ? 1.1 : i === max.length - 1 ? 1.32 : [0.75, 1, 0.84][(i - 1) % 3]
  )
  const beat = bpm ? (fps * 60) / bpm : 1
  let at = 0
  const result = []
  for (const [i, cap] of max.entries()) {
    const rest = length - at
    const lo = Math.max(minimum[i], rest - total(max.slice(i + 1)))
    const hi = Math.min(cap, rest - total(minimum.slice(i + 1)))
    // Redistribute time from short sources before snapping to the beat.
    let a = 0,
      b = length * 2
    for (let j = 0; j < 30; j++) {
      const t = (a + b) / 2
      if (total(max.slice(i).map((c, k) => clamp(weights[i + k] * t, minimum[i + k], c))) < rest) a = t
      else b = t
    }
    const ideal = clamp(Math.round(weights[i] * b), lo, hi)
    const snapped = Math.round(Math.round((at + ideal) / beat) * beat) - at
    const n = snapped >= lo && snapped <= hi ? snapped : ideal
    result.push(n)
    at += n
  }
  return result
}
// Measure a bounded number of short RMS windows without retaining PCM.
// Prefer a continuous stretch of ambience over a bump, shout or mic dropout.
async function levels(path, meta, signal) {
  if (!meta.audio) return []
  const width = Math.max(0.08, meta.duration / 4096)
  const sums = []
  await sound(
    path,
    meta,
    () => {},
    signal,
    -90,
    false,
    inputFlags,
    (t, rms) => {
      const i = Math.floor(t / width)
      const slot = (sums[i] ??= { power: 0, n: 0, t })
      slot.power += rms * rms
      slot.n++
    }
  )
  return sums
    .filter(Boolean)
    .map(({ power, n, t }) => ({ time: t, db: 10 * Math.log10(1e-10 + power / n) }))
}
function ambience(envelope, start, count) {
  const sample = envelope
    .filter((t) => t.time * fps >= start && t.time * fps < start + count)
    .map((t) => t.db)
    .sort((a, b) => a - b)
  if (!sample.length) return { cost: 0, gain: 1 }
  const mid = sample[Math.floor(sample.length * 0.5)]
  const loud = sample.at(-1),
    quiet = sample[0]
  const jump = Math.max(0, loud - mid - 5) + Math.max(0, mid - quiet - 9) * 0.4
  const cost = mid < -70 ? 0 : Math.min(2, jump * 0.09)
  const gain = mid < -70 ? 1 : Math.min(2.4, 10 ** (Math.min(-27 - mid, -15 - loud) / 20))
  return { cost, gain: +gain.toFixed(4) }
}
export function takeWindow(thumbs, duration, count, envelope = []) {
  const available = Math.floor(duration * fps + 1e-4) - count
  let best = -Infinity,
    from = 0
  const candidates = new Set([0, Math.floor(available / 2), available])
  for (const t of thumbs) candidates.add(clamp(Math.round(t.time * fps - count / 2), 0, available))
  for (const start of candidates) {
    const inside = thumbs.filter((t) => t.time * fps >= start && t.time * fps < start + count)
    if (!inside.length) continue
    const quality = inside.map((t, i) => {
      const motion = i ? t.change : 0
      const clarity = Math.min(t.contrast, 58) / 58
      const light = Math.min(1, (t.light - 4) / 57, (249 - t.light) / 56)
      return clarity * 1.4 + light + Math.min(9, motion) * 0.055 - Math.max(0, motion - 21) * 0.057
    })
    const jump = Math.max(0, ...inside.slice(1).map((t) => t.change - 36))
    const edge = Math.max(0, ...inside.map((t) => (t.edgeJump || 0) - 32))
    const handle = clamp(Math.min(start, available - start) / fps, 0, 1)
    const score =
      (0.68 * total(quality)) / quality.length +
      0.32 * Math.min(...quality) -
      jump * 0.045 +
      handle * 0.11 -
      edge * 0.023 -
      ambience(envelope, start, count).cost
    if (score > best) {
      best = score
      from = start
    }
  }
  return from
}
async function pool(rows, signal, worker) {
  const data = []
  let index = 0
  async function next() {
    while (index < rows.length) {
      signal?.throwIfAborted()
      const i = index++
      data[i] = await worker(rows[i], i)
    }
  }
  const results = await Promise.allSettled([next(), next()])
  const error = results.find((r) => r.status === 'rejected')
  if (error) throw error.reason
  return data
}
function dimensions(aspect, meta) {
  const shape =
    aspect === 'auto'
      ? meta.width > meta.height
        ? 'landscape'
        : meta.height > meta.width
          ? 'portrait'
          : 'square'
      : aspect
  return shape === 'portrait' ? [1080, 1920] : shape === 'square' ? [1080, 1080] : [1920, 1080]
}
async function part(input, shot, file, signal) {
  const { width, height, first, count } = shot
  const seconds = count / fps
  const video =
    '[0:V:0]setpts=PTS-STARTPTS,fps=30,scale=' +
    width +
    ':' +
    height +
    ':force_original_aspect_ratio=increase:flags=lanczos,crop=' +
    width +
    ':' +
    height +
    ',setsar=1,format=yuv420p,trim=end_frame=' +
    count +
    ',setpts=N[v]'
  const audio = input.meta.audio
    ? '[0:a:0]aresample=48000:async=1:first_pts=0,aformat=channel_layouts=stereo'
    : 'anullsrc=r=48000:cl=stereo'
  const graph =
    video +
    ';' +
    audio +
    ',volume=' +
    shot.gain +
    ',apad=whole_len=' +
    count * 1600 +
    ',atrim=end_sample=' +
    count * 1600 +
    ',asetpts=N/SR/TB[a]'
  await encode(
    [
      '-ss',
      first / fps,
      '-t',
      seconds + 0.25,
      ...inputFlags,
      '-i',
      input.path,
      '-filter_complex',
      graph,
      '-map',
      '[v]',
      '-map',
      '[a]',
      '-map_metadata',
      '-1',
      '-c:v',
      'libx264',
      '-crf',
      15,
      '-preset',
      'veryfast',
      '-pix_fmt',
      'yuv420p',
      '-threads',
      '4',
      '-c:a',
      'pcm_s16le',
      file,
    ],
    { signal }
  )
  const out = await inspect(file, signal)
  if (out.frames !== count || out.width !== width || out.height !== height)
    throw Error('素材帧不足，请检查 ' + input.name + ' 的尾部或时间码')
}
export async function makeReel(playlist, destination, dir, emit, signal, library) {
  const { inputs, target, music, aspect } = playlist
  const tmp = await mkdtemp(join(dir, '.assemble-'))
  try {
    const rows = await pool(inputs, signal, async ({ path, name }, i) => {
      const meta = await inspect(path, signal)
      const folder = join(tmp, 'sample-' + i)
      await mkdir(folder)
      name = name || basename(path)
      emit('vision', 'start', 0, '分析镜头 ' + (i + 1) + ' · ' + name)
      const [samples, envelope] = await Promise.all([
        frames(path, meta, folder, () => {}, signal),
        levels(path, meta, signal),
      ])
      emit('vision', 'finish', 0, '找到 ' + samples.length + ' 个候选画面 · ' + name)
      return { path, name, meta, samples, envelope }
    })
    const bpm = music === 'off' ? null : bedOptions(music).bpm
    const lengthsBySource = lengths(
      rows.map((row) => row.meta.duration),
      target,
      bpm
    )
    const [width, height] = dimensions(aspect, rows[0].meta)
    const primary = []
    let pos = 0,
      at = 0
    const shots = rows.map(({ name, meta, samples, envelope }, i) => {
      const length = lengthsBySource[i]
      const start = takeWindow(samples, meta.duration, length, envelope)
      const { gain } = ambience(envelope, start, length)
      const first = Math.max(0, start - 30),
        last = Math.min(Math.floor(meta.duration * fps + 1e-4), start + length + 30)
      const from = pos + start - first,
        to = from + length,
        count = last - first
      const shot = {
        id: 'take-' + (i + 1),
        name,
        width,
        height,
        gain,
        sourceDuration: meta.duration,
        first,
        count,
        start,
        length,
        pos,
        at,
      }
      pos += count
      at += length
      primary.push({ id: shot.id, from, to })
      emit(
        'vision',
        'select',
        shot.at / fps,
        name + ' · 选取 ' + (start / fps).toFixed(2) + '–' + ((start + length) / fps).toFixed(2) + ' 秒',
        { shot }
      )
      return shot
    })
    const names = await pool(rows, signal, async (row, i) => {
      const file = 'part-' + i + '.mov'
      await part(row, shots[i], join(tmp, file), signal)
      return file
    })
    // The concat file only contains file names generated above. No original
    // input paths, protocols or user-supplied expressions reach this parser.
    await writeFile(
      join(tmp, 'reel.ffconcat'),
      'ffconcat version 1.0\n' +
        names
          .map((file, i) => 'file ' + file + '\nduration ' + (shots[i].count / fps).toFixed(8) + '\n')
          .join('')
    )
    const mux = [
      '-map',
      '0:V:0',
      '-map',
      '0:a:0',
      '-c:v',
      'copy',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-movflags',
      '+faststart',
    ]
    const assembled = join(tmp, 'program.mp4')
    await encode(
      [
        '-protocol_whitelist',
        'file',
        '-f',
        'concat',
        '-safe',
        '1',
        '-i',
        'reel.ffconcat',
        ...mux,
        assembled,
      ],
      { cwd: tmp, signal }
    )
    const output = await inspect(assembled, signal)
    if (
      output.frames !== pos ||
      Math.abs(output.duration - pos / fps) > 0.04 ||
      Math.abs(output.fps - fps) > 0.001
    )
      throw Error('集锦合成的总帧数与素材不一致')
    if (library) {
      for (const [i, name] of names.entries()) {
        const file = join(tmp, 'take-' + i + '.mp4')
        await encode([...inputFlags, '-i', join(tmp, name), ...mux, file], { signal })
        const item = library.create(shots[i].name, 'take')
        const asset = await library.ingest(item, file, { uploaded: true })
        shots[i].asset = asset.id
      }
    }
    await rename(assembled, destination)
    return { fps, bpm, width, height, primary, shots }
  } finally {
    await rm(tmp, { force: true, recursive: true, maxRetries: 3 })
  }
}
