import { bedOptions } from '../public/soundtrack.js'
// Feed graphics into the same FFmpeg process as the cuts. Only one RGBA
// surface is live. Record the cue directions alongside each verified version.
import { createCanvas } from '@napi-rs/canvas'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeScore } from './score.js'
import { drawTitles, titleState } from '../public/graphics.js'

export const hasTitles = (edit) =>
  !!(
    edit.storyboard &&
    ((edit.captions.length && edit.storyboard.style !== 'plain') || edit.storyboard.scenes.length)
  )

export function* overlayFrames(edit, meta, w, h, signal) {
  const canvas = createCanvas(w, h),
    c = canvas.getContext('2d')
  const empty = Buffer.alloc(w * h * 4)
  let held, last
  for (let i = 0; i < edit.frames; i++) {
    signal?.throwIfAborted()
    const t = i / meta.fps,
      state = titleState(edit, t)
    if (!state.scene && !state.cue) {
      yield empty
      continue
    }
    if (!state.scene && held === state.cue && last) {
      yield last
      continue
    }
    c.clearRect(0, 0, w, h)
    drawTitles(c, t, w, h, edit, state)
    const frame = Buffer.from(canvas.data())
    if (!state.scene && state.cue && t - state.cue.start > 0.1) {
      held = state.cue
      last = frame
    }
    yield frame
  }
}
export function voiceFilter(mode) {
  return mode === 'studio'
    ? ',highpass=f=84,afftdn=nr=8:nf=-58:tn=1,equalizer=f=280:width_type=q:w=1.1:g=-1.4,equalizer=f=3600:width_type=q:w=1.1:g=1.5,acompressor=threshold=0.026:ratio=2.65:attack=8:release=128:makeup=1.8,loudnorm=I=-16.8:TP=-2.8:LRA=6:dual_mono=true,aresample=48000,aformat=channel_layouts=stereo,asetpts=N/SR/TB'
    : ''
}
export async function finish(mix, edit, meta, dir, first, signal) {
  const board = edit.storyboard
  if (!board) return
  const { music, sounds } = board
  await writeFile(join(dir, 'storyboard.json'), JSON.stringify(board, null, 2))
  const nodes = [mix.graph]
  let index = first + mix.args.filter((s) => s === '-i').length
  if (music !== 'off' || sounds.length) {
    const duration = edit.frames / meta.fps
    const n = Math.round(duration * 48000)
    const track = join(dir, 'score.wav')
    await writeScore(track, duration, sounds, bedOptions(music, !!edit.ambience))
    mix.args.push('-i', 'score.wav')
    const gain = edit.ambience ? 1 : music === 'scenic' && board.voice !== 'studio' ? 0.86 : 1.04
    nodes.push(
      '[' +
        index++ +
        ':a]aresample=48000,aformat=channel_layouts=stereo,atrim=end_sample=' +
        n +
        ',asetpts=N/SR/TB,volume=' +
        gain +
        '[bed]'
    )
    if (mix.audio) {
      nodes.push(
        mix.audio +
          '[bed]amix=inputs=2:duration=first:dropout_transition=0,volume=2,atrim=end_sample=' +
          n +
          '[scored]'
      )
      mix.audio = '[scored]'
    } else mix.audio = '[bed]'
  }
  if (hasTitles(edit)) {
    const W = Math.ceil(meta.width / 2) * 2,
      H = Math.ceil(meta.height / 2) * 2
    const scale = Math.min(1, 1920 / Math.max(W, H))
    const w = Math.max(2, Math.round((W * scale) / 2) * 2),
      h = Math.max(2, Math.round((H * scale) / 2) * 2)
    mix.args.push(
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-video_size',
      w + 'x' + h,
      '-framerate',
      edit.rate,
      '-i',
      'pipe:0'
    )
    mix.input = overlayFrames(edit, meta, w, h, signal)
    const fit = w === W && h === H ? '' : 'scale=' + W + ':' + H + ','
    nodes.push('[' + index + ':v]' + fit + 'setsar=1,format=rgba[letters]')
    nodes.push(mix.video + 'format=rgb24[basepic]')
    nodes.push(
      '[basepic][letters]overlay=x=0:y=0:alpha=premultiplied:format=rgb:eof_action=pass:repeatlast=0,format=yuv420p[titled]'
    )
    mix.video = '[titled]'
  }
  mix.graph = nodes.join(';\n')
}
