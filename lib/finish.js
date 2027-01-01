import { bedOptions } from '../public/soundtrack.js'
// Feed graphics into the same FFmpeg process as the cuts. Only one RGBA
// surface is live. Record the cue directions alongside each verified version.
import { createCanvas, Path2D } from '@napi-rs/canvas'
import { sceneEngine } from '../lab/web/scene-render.js'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeScore } from './score.js'
import { drawTitles, titleState } from '../public/graphics.js'

export const hasTitles = (edit) =>
  !!(
    edit.storyboard &&
    ((edit.captions?.length && edit.storyboard.style !== 'plain') || edit.storyboard.scenes?.length)
  )

// A scene is one composited layer. Fade the group after drawing so overlapping
// objects don't bleed through each other when the clip opacity is reduced.
function drawPlane(c, plane, time, W, H) {
  const scene = plane.active(time)
  if (!scene) return false
  const opacity = plane.opacity(scene)
  if (!opacity) return false
  c.clearRect(0, 0, W, H)
  c.save()
  try {
    sceneEngine.paint(c, plane, { time, W, H, range: plane.range, Path: Path2D })
    if (opacity < 1) {
      c.globalCompositeOperation = 'destination-in'
      c.globalAlpha = opacity
      c.fillStyle = '#000000'
      c.fillRect(0, 0, W, H)
    }
    return true
  } finally {
    c.restore()
  }
}

export function* overlayFrames(
  edit,
  meta,
  w,
  h,
  signal,
  { tracks = ['both'], frame, under = new Map() } = {}
) {
  const canvas = createCanvas(w, h),
    c = canvas.getContext('2d')
  const empty = Buffer.alloc(w * h * 4)
  let held, last
  const end = frame === undefined ? edit.frames : frame + 1
  for (let i = frame ?? 0; i < end; i++) {
    signal?.throwIfAborted()
    const t = i / meta.fps
    const state = titleState(edit, t)
    // A single rawvideo frame can carry stacked RGBA planes. Write the
    // planes in order, reusing one canvas rather than buffering a whole movie.
    for (const track of tracks) {
      if (typeof track === 'object') {
        // Straight alpha keeps the original video on the same YUV grid,
        // including during intervals without scene graphics.
        if (drawPlane(c, track, t, w, h)) {
          const rgba = c.getImageData(0, 0, w, h).data
          yield Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength)
        } else yield empty
        continue
      }
      if (under.has(track) && drawPlane(c, under.get(track), t, w, h)) {
        drawTitles(c, t, w, h, edit, state, undefined, track === 'both' ? undefined : track)
        yield Buffer.from(canvas.data())
        continue
      }
      const visible =
        track === 'title' ? state.scene : track === 'sub' ? state.cue : state.scene || state.cue
      if (!visible) {
        yield empty
        continue
      }
      if (!state.scene && held === state.cue && last) {
        yield last
        continue
      }
      c.clearRect(0, 0, w, h)
      drawTitles(c, t, w, h, edit, state, undefined, track === 'both' ? undefined : track)
      const pixels = Buffer.from(canvas.data())
      if (!state.scene && state.cue && t - state.cue.start > 0.1) {
        held = state.cue
        last = pixels
      }
      yield pixels
    }
  }
}

// The same compositor drives export and isolated preview frames. Old projects
// keep their combined title/caption design (including keyword suppression).
export function graphicsLayers(edit, meta, { order, index, signal, frame, captions = true, planes = [] }) {
  if (!hasTitles(edit) && !planes.length) return
  const active = frame === undefined ? null : titleState(edit, frame / meta.fps)
  const hasSub =
    captions &&
    edit.storyboard &&
    edit.storyboard.style !== 'plain' &&
    (active ? active.cue : edit.captions?.length)
  const hasTitle = active ? active.scene : edit.storyboard?.scenes?.length
  const tracks = order.filter((track) => (track === 'sub' ? hasSub : track === 'title' && hasTitle))
  // Keep the legacy combined pass when no picture separates the original
  // title and caption order, including edits that move only audio tracks.
  const title = order.indexOf('title')
  if (tracks.length && captions && title >= 0 && order[title + 1] === 'sub')
    tracks.splice(0, tracks.length, 'both')
  // When graphics are immediately below a title/caption, draw both on that
  // surface. A short ending card should not double the raw stream for a film.
  const under = new Map()
  for (const plane of planes) {
    const above = order[order.indexOf(plane.track) + 1]
    const text = above === 'title' && tracks.includes('both') ? 'both' : above
    if (tracks.includes(text)) under.set(text, plane)
    else tracks.push(plane)
  }
  if (!tracks.length) return
  const W = Math.ceil(meta.width / 2) * 2,
    H = Math.ceil(meta.height / 2) * 2
  const scale = Math.min(1, 1920 / Math.max(W, H))
  const w = Math.max(2, Math.round((W * scale) / 2) * 2),
    h = Math.max(2, Math.round((H * scale) / 2) * 2)
  const args = [
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgba',
    '-video_size',
    w + 'x' + h * tracks.length,
    '-framerate',
    edit.rate,
    '-i',
    'pipe:0',
  ]
  const input = overlayFrames(edit, meta, w, h, signal, { tracks, frame, under })
  const nodes = []
  const fit = w === W && h === H ? '' : 'scale=' + W + ':' + H + ','
  if (tracks.length > 1)
    nodes.push(`[${index}:v]split=${tracks.length}` + tracks.map((_, i) => `[plane${i}]`).join(''))
  const overlays = tracks.map((track, i) => {
    const source = tracks.length === 1 ? `[${index}:v]` : `[plane${i}]crop=${w}:${h}:0:${i * h},`
    nodes.push(`${source}${fit}setsar=1,format=rgba[letters${i}]`)
    if (typeof track === 'object')
      return {
        track: track.track,
        output: 'titled' + i,
        filter: `[letters${i}]overlay=x=0:y=0:alpha=straight:format=yuv420:eof_action=pass:repeatlast=0`,
      }
    return {
      track: track === 'both' ? 'sub' : track,
      output: 'titled' + i,
      filter:
        `format=rgb24[basepic${i}];[basepic${i}][letters${i}]` +
        'overlay=x=0:y=0:alpha=premultiplied:format=rgb:eof_action=pass:repeatlast=0,format=yuv420p',
    }
  })
  return { nodes, overlays, args, input }
}

export function voiceFilter(mode) {
  return mode === 'studio'
    ? ',highpass=f=84,afftdn=nr=8:nf=-58:tn=1,equalizer=f=280:width_type=q:w=1.1:g=-1.4,equalizer=f=3600:width_type=q:w=1.1:g=1.5,acompressor=threshold=0.026:ratio=2.65:attack=8:release=128:makeup=1.8,loudnorm=I=-16.8:TP=-2.8:LRA=6:dual_mono=true,aresample=48000,aformat=channel_layouts=stereo,asetpts=N/SR/TB'
    : ''
}
export async function finish(mix, edit, meta, dir, first) {
  const board = edit.storyboard
  if (!board) return
  const { music, sounds } = board
  await writeFile(join(dir, 'storyboard.json'), JSON.stringify(board, null, 2))
  const nodes = [mix.graph]
  const index = first + mix.args.filter((s) => s === '-i').length
  if (music !== 'off' || sounds.length) {
    const duration = edit.frames / meta.fps
    const n = Math.round(duration * 48000)
    const track = join(dir, 'score.wav')
    await writeScore(track, duration, sounds, bedOptions(music, !!edit.ambience))
    mix.args.push('-i', 'score.wav')
    // Cached score.wav may include event cues. A music fader must never
    // attenuate those cues or alter the cached source between edits.
    const level = edit.ambience ? 1 : music === 'scenic' && board.voice !== 'studio' ? 0.86 : 1.04
    const gain = level * (sounds.length ? 1 : (edit.musicGain ?? 1))
    nodes.push(
      '[' +
        index +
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
  mix.graph = nodes.join(';\n')
}
