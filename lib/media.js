import { pipeline } from 'node:stream/promises'
import { spawn } from 'node:child_process'
import ffmpeg from '@ffmpeg-installer/ffmpeg'
import ffprobe from '@ffprobe-installer/ffprobe'
import { resolve } from 'node:path'
import { stat } from 'node:fs/promises'

export const ff = process.env.FFMPEG_PATH || ffmpeg.path
export const probe = process.env.FFPROBE_PATH || ffprobe.path
// Fit the decoded frame without upscaling. Round each side to pixels, then
// down to an even size for 4:2:0. The bundled Intel macOS FFmpeg predates
// scale's force_divisible_by option.
const previewSide = (side) => `'max(2,2*trunc((${side}*min(1,960/max(iw,ih))+0.5)/2))'`
export const previewScale = `scale=${previewSide('iw')}:${previewSide('ih')}`
export const inputFlags = [
  '-protocol_whitelist',
  'file,pipe',
  '-format_whitelist',
  'mov,matroska,webm,avi,mpegts,mpeg,flv,ogg,asf,mov,mp4,m4a,3gp,3g2,mj2',
]
export function run(binary, args, { cwd, signal, input, data, progress, timeout = 3600000 } = {}) {
  return new Promise((ok, fail) => {
    const child = spawn(binary, args.map(String), {
      stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      cwd,
      signal,
      windowsHide: true,
      timeout,
    })
    let stderr = '',
      stdout = '',
      error
    if (input)
      pipeline(input, child.stdin).catch((e) => {
        if (e.code !== 'EPIPE' && e.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
          error = e
          child.kill()
        }
      })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-4096)
      progress?.(chunk)
    })
    if (!data) child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      try {
        if (data) data(chunk)
        else {
          stdout += chunk.toString()
          if (stdout.length > 4e6) throw Error('Too much metadata')
        }
      } catch (e) {
        error = e
        child.kill()
      }
    })
    child.on('error', fail)
    child.on('close', (code, why) => {
      if (error) fail(error)
      else if (code !== 0) fail(Error(stderr.trim() || 'Media process stopped: ' + (why || code)))
      else ok(stdout)
    })
  })
}
export const encode = (args, options) =>
  run(ff, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', ...args], options)
// FFmpeg autorotates phone footage before the filter graph. The canvas,
// crop coordinates and XML metadata must all see those display dimensions.
export function displaySize(v) {
  if (!v) return {}
  const rotation = Number(
    v.side_data_list?.find((s) => s.rotation != null)?.rotation ?? v.tags?.rotate ?? 0
  )
  const swap = Number.isFinite(rotation) && Math.abs(Math.round(rotation / 90)) % 2 === 1
  return swap ? { width: v.height, height: v.width } : { width: v.width, height: v.height }
}
export async function inspect(path, signal) {
  if (!(await stat(path)).isFile()) throw Error('Expected a local video file')
  const out = await run(
    probe,
    [
      '-v',
      'error',
      ...inputFlags,
      '-show_entries',
      'stream=codec_type,codec_name,channels,width,height,duration,avg_frame_rate,r_frame_rate,start_time,nb_frames:stream_disposition=attached_pic:stream_tags=rotate:stream_side_data_list:format=duration',
      '-of',
      'json',
      resolve(path),
    ],
    { signal, timeout: 30000 }
  )
  const { streams, format } = JSON.parse(out)
  const v = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic),
    a = streams.find((s) => s.codec_type === 'audio')
  const duration = Number(v?.duration || format?.duration)
  if (
    !v ||
    !Number.isFinite(duration) ||
    duration < 0.25 ||
    duration > 14400 ||
    v.width * v.height > 36000000
  )
    throw Error('Expected video between 0.25 seconds and 4 hours, up to 36 MP')
  const [num, den] = v.avg_frame_rate.split('/').map(Number)
  const fps = num / den
  const rate = fps >= 10 && fps <= 60 && num < 100000 && den < 10000 ? v.avg_frame_rate : '30/1'
  const [n, d] = rate.split('/').map(Number)
  return {
    duration,
    ...displaySize(v),
    rate,
    fps: n / d,
    codec: v.codec_name,
    channels: a?.channels || 0,
    audio: a?.codec_name || null,
    audioDuration: Number(a?.duration) || null,
    offset: (Number(a?.start_time) || 0) - (Number(v.start_time) || 0),
    frames: Number(v.nb_frames) || null,
  }
}
export async function frames(path, meta, dir, emit, signal) {
  const count = Math.max(1, Math.min(96, Math.ceil(meta.duration * 1.5)))
  const every = meta.duration / count
  let data = Buffer.alloc(0),
    last
  const thumbs = []
  await encode(
    [
      ...inputFlags,
      '-i',
      path,
      '-filter_complex',
      '[0:V:0]setpts=PTS-STARTPTS,fps=' +
        count +
        '/' +
        meta.duration +
        ':round=up,split=2[one][two];[one]scale=240:136:force_original_aspect_ratio=decrease,pad=240:136:(ow-iw)/2:(oh-ih)/2,setsar=1[thumb];[two]scale=32:18,format=gray[gray]',
      '-map',
      '[thumb]',
      '-frames:v',
      count,
      '-q:v',
      '4',
      'thumb-%03d.jpg',
      '-map',
      '[gray]',
      '-frames:v',
      count,
      '-c:v',
      'rawvideo',
      '-threads',
      '1',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    {
      cwd: dir,
      signal,
      data: (chunk) => {
        data = Buffer.concat([data, chunk])
        while (data.length >= 576) {
          const pic = data.subarray(0, 576)
          data = data.subarray(576)
          const edge = new Float32Array(48)
          let sum = 0,
            delta = 0,
            sq = 0
          for (let i = 0; i < 576; i++) {
            sum += pic[i]
            sq += pic[i] * pic[i]
            if (last) {
              const diff = Math.abs(pic[i] - last[i])
              delta += diff
              const row = Math.floor(i / 96),
                col = Math.floor((i % 32) / 4)
              if (row === 0 || row === 5 || col === 0 || col === 7) edge[row * 8 + col] += diff / 12
            }
          }
          const index = thumbs.length,
            time = +(index * every).toFixed(3)
          const entry = {
            index,
            time,
            light: Math.round(sum / 576),
            contrast: Math.round(Math.sqrt(Math.max(0, sq / 576 - (sum / 576) ** 2))),
            change: Math.round(delta / 576),
            edgeJump: Math.round(Math.max(0, Math.max(...edge) - delta / 576)),
          }
          thumbs.push(entry)
          last = pic
          if (index % Math.max(1, Math.round(count / 14)) === 0 || entry.change > 18)
            emit('vision', 'sample', time, '抽帧 · 亮度 ' + entry.light + ' / 255')
        }
      },
    }
  )
  if (!thumbs.length) throw Error('No frames decoded')
  return thumbs
}
export async function sound(
  path,
  meta,
  emit,
  signal,
  threshold = -38,
  wordTiming = false,
  flags = inputFlags,
  measure
) {
  if (!meta.audio) return { wave: [], quiet: [], threshold }
  const rate = 8000,
    step = wordTiming ? 80 : 160,
    buckets = 720
  const wave = Array(buckets).fill(0),
    quiet = [],
    gaps = []
  let i = 0,
    acc = 0,
    carry = Buffer.alloc(0),
    start = null,
    second = 0
  function end(time) {
    if (wordTiming && start !== null && time - start >= 0.075) gaps.push({ start, end: time })
    if (start !== null && time - start >= 0.3) {
      quiet.push({ start, end: time })
      emit('sound', 'quiet', start, '静音 ' + (time - start).toFixed(2) + ' 秒')
    }
    start = null
  }
  await encode(
    [...flags, '-i', path, '-map', '0:a:0', '-vn', '-ac', '1', '-ar', rate, '-f', 's16le', 'pipe:1'],
    {
      signal,
      data: (buf) => {
        const chunk = carry.length ? Buffer.concat([carry, buf]) : buf
        for (let k = 0; k + 1 < chunk.length; k += 2) {
          const s = chunk.readInt16LE(k) / 32768
          acc += s * s
          if (++i % step) continue
          const time = (i - step) / rate + meta.offset,
            rms = Math.sqrt(acc / step)
          acc = 0
          if (time < 0 || time >= meta.duration) continue
          measure?.(time, rms)
          const idx = Math.floor((time * buckets) / meta.duration)
          wave[idx] = Math.max(wave[idx], Math.min(100, Math.round(Math.sqrt(rms) * 210)))
          if (rms < 10 ** (threshold / 20)) {
            start ??= time
          } else end(time)
          if (time >= second) {
            emit(
              'sound',
              'sample',
              time,
              '检测音量 · ' + Math.round(20 * Math.log10(rms || 0.00001)) + ' dB'
            )
            second += meta.duration / 12
          }
        }
        carry = chunk.subarray(chunk.length - (chunk.length % 2))
      },
    }
  )
  end(Math.min(meta.duration, i / rate + meta.offset))
  return { wave, quiet, threshold, gaps }
}

// Compare decoded energy in the interior of every kept interval. A valid AAC
// stream with the right duration can still contain nothing but silence.
export async function verifyAudio(path, output, plan, sourceAudio, signal) {
  if (!output.audio) return { audio: false, checked: 0 }
  const result = await sound(path, output, () => {}, signal)
  const peak = (wave, duration, start, end) => {
    const lo = Math.ceil((start / duration) * wave.length),
      hi = Math.floor((end / duration) * wave.length)
    return Math.max(0, ...wave.slice(lo, hi))
  }
  let checked = 0
  const levels = plan.spans.map((s, i) => {
    const before = peak(sourceAudio.wave, plan.sourceDuration, s.start + 0.02, s.end - 0.02)
    const after = peak(result.wave, output.duration, s.output, s.output + s.duration)
    if (before >= 12 && (s.gain ?? 1) >= 0.15) {
      checked++
      if (after < 2) throw Error('Audio disappeared at cut ' + (i + 1))
    }
    return { before, after }
  })
  return { audio: true, checked, levels }
}
