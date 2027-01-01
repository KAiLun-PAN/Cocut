import { assetFlags } from './library.js'
import { graphicsLayers } from './finish.js'
import { sceneLang } from '../lab/web/scene.js'
import { sceneEngine } from '../lab/web/scene-render.js'
import { trackOrder } from './track-order.js'

// V1 is the full-frame opaque source. Tracks beneath it can be skipped
// entirely, including raw graphics planes. Audio is mixed independently.
export function pictureStack(plan) {
  const top = trackOrder(plan.trackOrder)
  return top
    .slice(0, top.indexOf('v1'))
    .filter((id) => ['sub', 'title', 'v2', 'v3'].includes(id))
    .reverse()
}

// Parse structured graphics once, never on individual frames. Use the same
// clip IDs and timing as the monitor, even after a cut has moved or a still
// has been seeked. An unbound scene sits just below the first text plane.
function sceneStack(code, clips, fps, order, frame) {
  const replace = new Set(),
    planes = []
  if (!code) return { replace, planes }
  const model = sceneLang.read(code)
  if (!model.ok) throw Error('无法导出场景 · 第 ' + model.line + ' 行 · ' + model.error)
  for (const group of sceneEngine.planes(model, clips, fps)) {
    if (frame != null && !group.active(frame / fps)) continue
    if (group.track === 'free') {
      const below = order.findIndex((t) => t === 'title' || t === 'sub')
      order.splice(below < 0 ? order.length : below, 0, 'free')
    } else {
      if (!order.includes(group.track)) continue
      for (const s of group.scenes) if (s.opts.overlay !== true) replace.add(s.opts.clip)
    }
    planes.push(group)
  }
  return { replace, planes }
}

// Secondary media uses the exact frame rate of the primary timeline.
// Strings supplied as names or paths are never interpolated into filters.
export function layerGraph(
  graph,
  plan,
  meta,
  library,
  { burn = false, first = 1, signal, frame, captions = true, sceneClips } = {}
) {
  const args = [],
    nodes = [graph],
    rate = meta.fps
  let v = 'v',
    audio = meta.audio ? 'a' : null,
    serial = 0
  const width = Math.ceil(meta.width / 2) * 2,
    height = Math.ceil(meta.height / 2) * 2
  const samples = (n) => Math.round((n * 48000) / rate)
  const channels = []
  const order = pictureStack(plan)
  const { replace, planes } = sceneStack(
    plan.liteScene,
    sceneClips || plan.layers || [],
    rate,
    order,
    frame
  )
  const overlays = []
  const layers = [...(plan.layers || [])].sort((a, b) => a.track.localeCompare(b.track) || a.at - b.at)
  for (const layer of layers) {
    const picture = layer.track.startsWith('v')
    if (picture && (!order.includes(layer.track) || replace.has(layer.id))) continue
    const item = library.get(layer.asset, layer.revision)
    const { from, at, frames, fit = 'cover', gain = 1, opacity = 1 } = layer
    const index = first + serial++,
      id = 'placed' + serial
    const still = item.kind === 'image'
    if (still) args.push('-loop', '1', '-framerate', plan.rate)
    else args.push('-ss', String(from / rate))
    args.push('-t', String((frames + 2) / rate), ...assetFlags, '-i', item.path)
    if (picture) {
      const pip = fit === 'pip',
        scale = pip ? (layer.scale ?? 0.36) : 1
      const w = Math.max(2, Math.round((width * scale) / 2) * 2),
        h = Math.max(2, Math.round((height * scale) / 2) * 2)
      const size =
        'scale=' +
        w +
        ':' +
        h +
        ':force_original_aspect_ratio=' +
        (fit === 'cover' ? 'increase,crop=' + w + ':' + h : 'decrease')
      const alpha = opacity < 1 ? ',colorchannelmixer=aa=' + opacity : ''
      nodes.push(
        '[' +
          index +
          ':V:0]setpts=PTS-STARTPTS,fps=' +
          plan.rate +
          ':round=up,trim=end_frame=' +
          frames +
          ',' +
          size +
          ',setsar=1,format=yuva420p' +
          (alpha ? ',format=rgba' + alpha : '') +
          // The fps filter already set time_base to the reciprocal frame rate.
          // Re-dividing frame numbers by floating-point FPS rounds early.
          ',setpts=N+' +
          at +
          '[' +
          id +
          ']'
      )
      const x = pip ? (layer.x ?? 0.96) : 0.5,
        y = pip ? (layer.y ?? 0.08) : 0.5
      overlays.push({
        track: layer.track,
        output: 'vis' + serial,
        filter:
          '[' +
          id +
          ']overlay=x=(W-w)*' +
          x +
          ':y=(H-h)*' +
          y +
          // In older FFmpeg builds overlay's n is not a stable output
          // frame counter when the secondary input has a delayed start.
          ":repeatlast=0:eof_action=pass:enable='between(t," +
          ((at - 0.5) / rate).toFixed(9) +
          ',' +
          ((at + frames - 0.5) / rate).toFixed(9) +
          ")'",
      })
    } else if (gain > 0) {
      const n = samples(at + frames) - samples(at)
      // adelay accepts sample counts. Rounding the start to whole milliseconds
      // could shift a transient by up to 24 samples after a ripple trim.
      const delay = samples(at) + 'S'
      const ramp = Math.min(Math.floor(n / 3), 720)
      nodes.push(
        '[' +
          index +
          ':a:0]aresample=48000,aformat=channel_layouts=stereo,atrim=end_sample=' +
          n +
          ',asetpts=N/SR/TB,volume=' +
          gain +
          ',afade=t=in:ss=0:ns=' +
          ramp +
          ',afade=t=out:ss=' +
          Math.max(0, n - ramp) +
          ':ns=' +
          ramp +
          ',adelay=' +
          delay +
          '|' +
          delay +
          // amix normalizes the surviving inputs as soon as one ends.
          // Keep every bus live so a short cue cannot double the voice.
          ',apad=whole_len=' +
          (samples(plan.frames) + 4800) +
          '[' +
          id +
          ']'
      )
      channels.push(id)
    }
  }
  if (burn && order.includes('sub')) {
    overlays.push({
      track: 'sub',
      output: 'burned',
      filter: "subtitles=burn.srt:force_style='Fontsize=20,MarginV=21,Outline=1.3,Shadow=0,Bold=1'",
    })
  }
  const graphics = graphicsLayers(plan, meta, {
    order,
    index: first + serial,
    signal,
    frame,
    captions,
    planes,
  })
  if (graphics) {
    args.push(...graphics.args)
    nodes.push(...graphics.nodes)
    overlays.push(...graphics.overlays)
  }
  overlays.sort((a, b) => order.indexOf(a.track) - order.indexOf(b.track))
  for (const { output, filter } of overlays) {
    nodes.push('[' + v + ']' + filter + '[' + output + ']')
    v = output
  }
  if (channels.length) {
    if (!audio) {
      nodes.push('anullsrc=r=48000:cl=stereo,atrim=end_sample=' + samples(plan.frames) + '[silent]')
      audio = 'silent'
    }
    const n = channels.length + 1
    nodes.push(
      [audio, ...channels].map((ch) => '[' + ch + ']').join('') +
        'amix=inputs=' +
        n +
        ':duration=first:dropout_transition=0,volume=' +
        n +
        ',atrim=end_sample=' +
        samples(plan.frames) +
        '[mixed]'
    )
    audio = 'mixed'
  }
  return {
    graph: nodes.join(';\n'),
    args,
    video: '[' + v + ']',
    audio: audio ? '[' + audio + ']' : null,
    input: graphics?.input,
  }
}
