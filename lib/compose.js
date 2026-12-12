// Stream one transparent overlay to FFmpeg. Source pixels and audio stay in
// the native decoder. A frame is copied before the canvas can be reused.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { rm, rename } from 'node:fs/promises'
import { createCanvas } from '@napi-rs/canvas'
import { ff, inspect, inputFlags } from './media.js'

export async function compose({
  input,
  output,
  paint,
  width,
  height,
  fps = 30,
  rate,
  offset = 0,
  duration,
  bed,
  bedGain = 1,
  voice = 'keep',
  grade = '',
  crf = 17,
  signal,
  onProgress = () => {},
  frames = Math.round(duration * fps),
}) {
  const source = await inspect(input, signal)
  if (
    !width ||
    !height ||
    width * height > 9000000 ||
    width % 2 ||
    height % 2 ||
    frames < 1 ||
    duration > 1200 ||
    duration + offset > source.duration + 0.2
  )
    throw Error('Invalid overlay dimensions or range')
  const canvas = createCanvas(width, height),
    c = canvas.getContext('2d')
  const partial = resolve(output) + '.rendering.mp4',
    time = frames / fps
  const frameRate = rate || String(fps)
  let graph =
    '[1:V:0]setpts=PTS-STARTPTS,fps=' +
    frameRate +
    ',scale=' +
    width +
    ':' +
    height +
    ':force_original_aspect_ratio=increase,crop=' +
    width +
    ':' +
    height +
    ',setsar=1' +
    (grade ? ',' + grade : '') +
    ',format=rgb24[base];[base][0:v]overlay=x=0:y=0:alpha=premultiplied:format=rgb:shortest=1,format=yuv420p[out]'
  const audio = source.audio || bed
  if (source.audio) {
    graph +=
      ';[1:a:0]asetpts=PTS-STARTPTS,aresample=48000,apad=whole_len=' +
      Math.ceil(time * 48000) +
      ',atrim=duration=' +
      time
    if (voice === 'studio')
      graph +=
        ',highpass=f=86,afftdn=nr=9:nf=-58:tn=1,equalizer=f=280:width_type=q:w=1.1:g=-1.6,equalizer=f=3500:width_type=q:w=1.1:g=1.7,acompressor=threshold=0.025:ratio=2.7:attack=8:release=128:makeup=1.9,loudnorm=I=-16.5:TP=-2.4:LRA=6:dual_mono=true,aresample=48000'
    if (voice === 'narration')
      graph +=
        ',highpass=f=77,lowpass=f=15600,acompressor=threshold=0.06:ratio=2.1:attack=12:release=125:makeup=1.45,loudnorm=I=-17:TP=-2:LRA=7:dual_mono=true,aresample=48000'
    graph += ',aformat=channel_layouts=stereo[voice]'
  }
  if (bed)
    graph +=
      ';[2:a]aresample=48000,aformat=channel_layouts=stereo,volume=' +
      bedGain +
      ',apad=whole_len=' +
      Math.ceil(time * 48000) +
      ',atrim=duration=' +
      time +
      '[score]'
  if (audio) {
    graph +=
      ';' +
      (source.audio ? '[voice]' : '') +
      (bed ? '[score]' : '') +
      (source.audio && bed ? 'amix=inputs=2:duration=first:dropout_transition=0,volume=2,' : '') +
      'afade=t=out:st=' +
      Math.max(0, time - 0.16) +
      ':d=0.16[sound]'
  }
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgba',
    '-video_size',
    width + 'x' + height,
    '-framerate',
    frameRate,
    '-i',
    'pipe:0',
    '-ss',
    String(offset),
    ...inputFlags,
    '-i',
    resolve(input),
    ...(bed ? ['-i', resolve(bed)] : []),
    '-filter_complex',
    graph,
    '-map',
    '[out]',
    ...(audio ? ['-map', '[sound]', '-c:a', 'aac', '-b:a', '192k'] : []),
    '-t',
    String(time),
    '-pix_fmt',
    'yuv420p',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    String(crf),
    '-movflags',
    '+faststart',
    partial,
  ]
  const proc = spawn(ff, args, { signal, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] })
  let message = '',
    error
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (s) => (message = (message + s).slice(-3000)))
  proc.on('error', (e) => {
    error = e
  })
  proc.stdin.on('error', (e) => {
    error = e
  })
  const done = new Promise((ok) => proc.once('close', ok))
  try {
    for (let frame = 0; frame < frames; frame++) {
      signal?.throwIfAborted()
      if (error || proc.stdin.destroyed) throw error || Error('Encoder stopped')
      c.save()
      c.clearRect(0, 0, width, height)
      paint(c, frame / fps, { frame, width, height, frames })
      c.restore()
      if (!proc.stdin.write(Buffer.from(canvas.data()))) await once(proc.stdin, 'drain')
      if (frame % Math.ceil(fps) === 0) onProgress(frame, frames)
    }
    proc.stdin.end()
    if ((await done) !== 0 || error) throw error || Error(message)
    const result = await inspect(partial, signal)
    if (
      (result.frames && result.frames !== frames) ||
      Math.abs(result.duration - time) > 0.9 / fps ||
      !!result.audio !== !!audio ||
      (result.audioDuration && Math.abs(result.duration - result.audioDuration) > 0.08)
    )
      throw Error('Motion output failed duration or stream checks ' + JSON.stringify(result))
    await rename(partial, output)
    return result
  } catch (e) {
    proc.kill()
    await done
    throw new Error(message || e.message, { cause: e })
  } finally {
    await rm(partial, { force: true })
  }
}
