// Render a saved version's action recording into a local movie. The monitor
// uses the actual export. Pointer timing is compressed to the preview duration.
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { mkdtemp, readFile, rename, rm, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { stage, phaseAt } from '../public/stage.js'
import { sequence, assemble } from '../public/sequence.js'
import { tools } from './paint.js'
import { encode, inputFlags, inspect } from './media.js'
import { readJSON, under } from './library.js'
import { writeScore } from './score.js'
export const playbackOptions = z
  .object({
    version: z.number().int().positive().optional(),
    from: z.number().finite().nonnegative().default(0),
    duration: z.number().min(0.3).max(60).default(23),
    clicks: z.boolean().default(true),
  })
  .strict()

// Ignore unrelated bin entries, original names and paths. A title or sound
// must retain the exact poster used by the revision on the saved timeline.
async function pinned(dir, layers) {
  if (!layers?.length) return []
  const { items } = await readJSON(await under(dir, 'library.json'))
  const assets = new Map()
  for (const layer of layers) {
    const id = z.string().uuid().parse(layer.asset)
    const revision = z.number().int().positive().parse(layer.revision)
    const key = id + '-' + revision
    if (assets.has(key)) continue
    const item = items.find((m) => m.id === id)
    const entry = item && [item, ...(item.revisions || [])].find((i) => i.revision === revision)
    if (!entry) throw Error('Missing material revision')
    const thumb = await under(dir, join('media', id, 'v' + revision + '.thumb.jpg'))
    const image = await loadImage(await readFile(thumb))
    const name =
      { v2: '覆盖画面', v3: '画中画', a2: '配乐', a3: '音效' }[layer.track] +
      ' ' +
      String(assets.size + 1).padStart(2, '0')
    assets.set(key, { key, id, name, image, wave: entry.wave, duration: entry.duration })
  }
  return [...assets.values()]
}
export async function playback(directory, config = {}, signal) {
  const dir = await realpath(directory)
  const opts = playbackOptions.parse(config)
  const manifest = await readJSON(await under(dir, 'project.json'))
  const version = z
    .number()
    .int()
    .positive()
    .max(manifest.version)
    .parse(opts.version ?? manifest.version)
  const folder = await under(dir, 'v' + version)
  const movie = await under(folder, 'cut.mp4')
  const [analysis, edit, saved, motion, media] = await Promise.all([
    under(dir, 'analysis.json').then(readJSON),
    under(folder, 'edit.json').then(readJSON),
    under(folder, 'actions.json').then(readJSON),
    readJSON(new URL('../public/motion.json', import.meta.url)),
    inspect(movie, signal),
  ])
  const tape = sequence(edit, analysis)
  // Reconstruct the published decision before drawing anything. Retain the
  // exact recorded fade values even when re-opening an earlier version.
  const plan = assemble(saved)
  const compact = (s) => s.map(({ from, to, at, gain }) => ({ from, to, at, gain }))
  if (
    saved.output !== media.frames ||
    saved.frames !== tape.frames ||
    saved.rate !== tape.rate ||
    !isDeepStrictEqual(compact(plan.spans), compact(edit.spans)) ||
    !isDeepStrictEqual(plan.captions, edit.captions) ||
    !isDeepStrictEqual(plan.layers || [], edit.layers || []) ||
    !isDeepStrictEqual(plan.storyboard, edit.storyboard) ||
    !isDeepStrictEqual(
      saved.actions.map((a) => [a.id, a.op]),
      tape.actions.map((a) => [a.id, a.op])
    )
  )
    throw Error('Saved actions do not match the export')
  tape.actions = saved.actions
  const assets = await pinned(dir, edit.layers)
  const images = []
  for (const t of analysis.thumbs) {
    signal?.throwIfAborted()
    const index = z.number().int().nonnegative().parse(t.index)
    images.push(
      await loadImage(
        await readFile(await under(dir, 'thumb-' + String(index + 1).padStart(3, '0') + '.jpg'))
      )
    )
  }
  const start = opts.from
  // A complete 24 fps clip may end on a half-frame at 30 fps. Preserve
  // native timing for complete short programmes, downsample long previews.
  const full = start === 0 && opts.duration + 0.005 >= media.duration && media.fps <= 30
  const fps = full ? media.fps : 30
  const rate = full ? media.rate : '30/1'
  const frames = full
    ? media.frames
    : Math.floor(Math.min(opts.duration, media.duration - start) * fps + 0.0001)
  const seconds = frames / fps
  if (seconds < 0.25) throw Error('请给回放至少留 0.3 秒')
  const temp = await mkdtemp(join(dir, '.playback-'))
  try {
    const { input, ticks, stats, W, H, monitor } = layout({
      analysis,
      edit,
      images,
      assets,
      tape,
      motion,
      start,
      frames,
      fps,
      version,
      signal,
    })
    const video = join(temp, 'picture.mp4')
    const size = W + 'x' + H
    // Keep the monitor transparent in the UI layer so a dragged clip and its
    // pointer can pass over the playing video without disappearing behind it.
    const graph =
      '[1:V:0]setpts=PTS-STARTPTS,fps=' +
      rate +
      ',scale=' +
      monitor.width +
      ':' +
      monitor.height +
      ':force_original_aspect_ratio=decrease,setsar=1,pad=' +
      W +
      ':' +
      H +
      ':' +
      (monitor.x + monitor.width / 2) +
      '-iw/2:' +
      (monitor.y + monitor.height / 2) +
      '-ih/2:color=0x09090b,format=rgb24[picture];' +
      '[picture][0:v]overlay=alpha=premultiplied:format=rgb:x=0:y=0:shortest=1,format=yuv420p[screen]'
    await encode(
      [
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgba',
        '-video_size',
        size,
        '-framerate',
        rate,
        '-i',
        'pipe:0',
        '-ss',
        start,
        '-t',
        seconds + 0.15,
        ...inputFlags,
        '-i',
        movie,
        '-filter_complex',
        graph,
        '-map',
        '[screen]',
        '-frames:v',
        frames,
        '-c:v',
        'libx264',
        '-an',
        '-crf',
        16,
        '-preset',
        'veryfast',
        video,
      ],
      { signal, input }
    )
    const sound = join(temp, 'clicks.wav'),
      partial = join(temp, 'playback.mp4')
    await writeScore(sound, seconds, opts.clicks ? ticks : [], { music: false })
    const args = ['-i', video, '-i', sound]
    const length = Math.round(48000 * seconds)
    let mix =
      '[1:a]aresample=48000,aformat=channel_layouts=stereo,apad=whole_len=' +
      length +
      ',atrim=end_sample=' +
      length +
      '[ticks]'
    if (media.audio) {
      args.push('-ss', start, '-t', seconds + 0.1, ...inputFlags, '-i', movie)
      mix +=
        ';[2:a:0]aresample=48000,aformat=channel_layouts=stereo,apad=whole_len=' +
        length +
        ',atrim=end_sample=' +
        length +
        ',afade=t=in:ss=0:ns=960,afade=t=out:ss=' +
        Math.max(0, length - 2400) +
        ':ns=2400,volume=0.86[voice];[voice][ticks]amix=inputs=2:duration=first:dropout_transition=0,volume=2[out]'
    }
    await encode(
      [
        ...args,
        '-filter_complex',
        mix,
        '-map',
        '0:v',
        '-map',
        media.audio ? '[out]' : '[ticks]',
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-b:a',
        '160k',
        '-map_metadata',
        '-1',
        '-movflags',
        '+faststart',
        partial,
      ],
      { signal }
    )
    const output = await inspect(partial, signal)
    if (output.frames !== frames || !output.audio || Math.abs(output.audioDuration - seconds) > 0.06)
      throw Error('Playback duration mismatch')
    signal?.throwIfAborted()
    const name = 'replay-v' + version + '-' + randomUUID() + '.mp4'
    const mp4 = join(dir, name)
    await rename(partial, mp4)
    return { mp4, version, from: start, duration: seconds, actions: saved.actions.length, ...stats }
  } finally {
    await rm(temp, { force: true, recursive: true, maxRetries: 3 })
  }
}

function layout({ analysis, edit, images, assets, tape, motion, start, frames, fps, version, signal }) {
  const stats = { maxCursors: 0 }
  const tall = analysis.meta.height > analysis.meta.width
  const inspector = tall && edit.captions.length > 0
  const monitor = { x: 336, y: 86, width: inspector ? 864 : 1200, height: 396 }
  const W = 1536,
    H = 864,
    canvas = createCanvas(W, H),
    c = canvas.getContext('2d')
  const { box, rule, label, circle } = tools(c)
  const rect = (x, y, width, height) => ({ x, y, width, height, bottom: y + height })
  const L = 76,
    w = W - L - 18
  const rows = { ruler: rect(L, 576, w, 24) }
  const tracks = [
    ['samples', '采样', 14],
    ['marks', '剪点', 18],
    ['v3', 'V3  叠加', 25],
    ['v2', 'V2  叠加', 30],
    ['subs', '字幕', 24],
    ['shots', 'V1  主片', 52],
    ['audio', 'A1  原声', 30],
    ['a2', 'A2  配乐', 25],
    ['a3', 'A3  音效', 25],
  ].filter(([id]) => {
    if (['v3', 'v2', 'a2', 'a3'].includes(id)) return tape.layers.some((l) => l.track === id)
    if (id === 'subs') return !!edit.captions.length
    if (id === 'audio') return !!analysis.meta.audio
    return true
  })
  const total = tracks.reduce((v, x) => v + x[2] + 4, 0)
  let y = 604
  for (const [id, , height] of tracks) {
    const h = Math.round(((height + 4) * 252) / total) - 4
    rows[id] = rect(L, y, w, h)
    y += h + 4
  }
  for (const id of ['v2', 'v3', 'a2', 'a3', 'subs', 'audio']) rows[id] ??= rect(L, y, w, 0)
  const bank = [],
    crew = [rows.samples],
    ticks = []
  const white = '#f0f0f2',
    muted = '#a3a3aa',
    panel = '#1b1b1e',
    line = '#2f2f32',
    accent = '#a8caff'
  function text(s, x, y, size = 15, color = white, weight = 530, max = 500, align = 'left', face = 'sans') {
    label(s, x, y, size, color, { weight, align, max, face })
  }
  const stamp = (n) =>
    String(Math.floor(n / 60)).padStart(2, '0') + ':' + (n % 60).toFixed(2).padStart(5, '0')
  function button(s, x, y, w, h, fill = '#2d3036', color = white) {
    box(x, y, w, h, fill, 6)
    text(s, x + w / 2, y + h / 2 + 1, 15, color, 630, w - 12, 'center')
  }
  function triangle(x, y, color, s = 10) {
    c.beginPath()
    c.moveTo(x - s * 0.6, y - s)
    c.lineTo(x + s, y)
    c.lineTo(x - s * 0.6, y + s)
    c.closePath()
    c.fillStyle = color
    c.fill()
  }
  function background() {
    box(0, 0, W, H, '#0a0a0c')
    box(0, 0, W, 49, panel)
    text('可剪 Cocut', 20, 25, 20, white, 700)
    text('⌄', 141, 22, 15, muted)
    text('协作回放    /    v' + version, W / 2, 25, 16, white, 540, 320, 'center')
    button('协作剪辑', 1292, 8, 107, 33, '#303033')
    button('导出  ↓', 1420, 8, 95, 33, white, '#1a1a1c')
    box(0, 51, 334, 476, panel)
    box(336, 51, W - 336, 476, panel)
    text('素材库', 18, 76, 16, white, 640)
    button('＋  导入', 239, 61, 78, 31)
    box(16, 106, 302, 39, '#27272a', 6)
    text('拖入视频、图片或音频', 167, 126, 14, muted, 450, 270, 'center')
    rows.assets = {}
    const items = [
      {
        id: 'main',
        name: analysis.reel ? '组合片段' : '原始素材',
        image: images[Math.floor(images.length * 0.65)],
        duration: analysis.meta.duration,
      },
      ...assets,
    ]
    for (const [i, item] of items.entries()) {
      const x = 16 + (i % 2) * 156,
        y = 161 + Math.floor(i / 2) * 119
      const tile = rect(x, y, 146, 82)
      if (!i) bank.push(tile)
      else rows.assets[item.key] = { ...item, rect: i < 6 ? tile : rect(239, 61, 78, 31) }
      if (i >= 6) continue
      c.save()
      c.beginPath()
      c.roundRect(x, y, 146, 82, 5)
      c.clip()
      box(x, y, 146, 82, '#0d0d0e')
      if (item.image) {
        const h = Math.min(82, (146 * item.image.height) / item.image.width)
        const w = (h * item.image.width) / item.image.height
        c.drawImage(item.image, x + (146 - w) / 2, y + (82 - h) / 2, w, h)
      }
      if (item.duration) {
        box(x + 89, y + 59, 53, 20, '#000a', 3)
        text(stamp(item.duration).slice(0, 5), x + 115, y + 69, 12, white, 560, 49, 'center', 'mono')
      }
      if (!i) {
        box(x + 4, y + 4, 41, 21, '#0a0a0da0', 4)
        text('主片', x + 11, y + 15, 12)
      }
      c.restore()
      text(item.name, x + 2, y + 99, 14, '#dbdbdf', 480, 143)
    }
    text('原片', 361, 70, 14, muted)
    button('成片', 414, 56, 57, 26)
    box(336, 86, W - 336, 396, '#09090b')
    c.clearRect(monitor.x, monitor.y, monitor.width, monitor.height)
    if (inspector) {
      box(1200, 51, 336, 476, panel)
      rule(1200, 51, 1200, 527, '#07070b', 2)
      text('字幕', 1221, 76, 16, white, 640)
      text(edit.captions.length + ' 句', 1514, 76, 13, muted, 500, 83, 'right')
      rule(1217, 99, 1516, 99, line, 1)
    }
    const cx = monitor.x + monitor.width / 2
    box(cx - 6, 496, 4, 16, white)
    box(cx + 2, 496, 4, 16, white)
    c.save()
    c.translate(cx - 50, 504)
    c.scale(-1, 1)
    triangle(0, 0, white, 7)
    c.restore()
    triangle(cx + 50, 504, white, 7)
    text('⛶', monitor.x + monitor.width - 31, 504, 18, muted)
    box(0, 529, W, H - 529, panel)
    text('时间线', 18, 552, 16, white, 650)
    rule(90, 542, 90, 562, line)
    button('暂停', 111, 538, 62, 29)
    rule(0, 574, W, 574, line)
    for (const [id, name] of tracks) {
      const r = rows[id]
      box(r.x, r.y, r.width, r.height, '#232326', 4)
      text(name, 14, r.y + r.height / 2, 13, '#b8bbc4')
    }
  }

  background()
  const chrome = createCanvas(W, H)
  chrome.getContext('2d').drawImage(canvas, 0, 0)
  Object.assign(rows, { bank, crew })
  let now = 0,
    lastTick = -1
  const draw = stage({
    ctx: c,
    tape,
    analysis,
    edit,
    images,
    motion,
    click: (freq) => {
      if (now - lastTick > 0.062) {
        ticks.push({ time: now, type: freq > 950 ? 'key' : 'tap', gain: 0.85 })
        lastTick = now
      }
    },
  })
  function render(t, p) {
    c.clearRect(0, 0, W, H)
    c.drawImage(chrome, 0, 0)
    if (inspector) {
      const rows = edit.captions
      const i = Math.max(
        0,
        rows.findLastIndex((r) => r.start <= t)
      )
      const first = Math.max(0, Math.min(i - 2, rows.length - 6))
      for (let j = first; j < Math.min(first + 6, rows.length); j++) {
        const cue = rows[j],
          y = 112 + 67 * (j - first),
          focus = t >= cue.start && t < cue.end
        if (focus) box(1214, y, 309, 60, '#32353d', 6)
        text(stamp(cue.start), 1228, y + 15, 12, focus ? accent : muted, 520, 100, 'left', 'mono')
        if (tape.actions.some((a) => a.op === 'graphic' && a.scene.cue === cue.id))
          text('动效', 1504, y + 14, 11, '#e6bd84', 520, 43, 'right')
        text(cue.text, 1228, y + 40, 15, focus ? white : '#c7c7ce', focus ? 660 : 470, 278)
      }
    }
    text(stamp(t), 356, 505, 14, white, 650, 92, 'left', 'mono')
    text('/  ' + stamp(edit.duration), 439, 505, 14, muted, 500, 106, 'left', 'mono')
    box(196, 550, 222, 4, '#52545c', 4)
    box(196, 550, 222 * p, 4, accent, 4)
    circle(196 + 222 * p, 552, 6, accent)
    text(phaseAt(p), 437, 552, 14, '#d4d4d6')
    const { active } = draw(p, rows, { width: W, height: H })
    stats.maxCursors = Math.max(stats.maxCursors, active)
    text(
      active + ' 个光标    ·    ' + tape.actions.length + ' 条操作',
      1511,
      552,
      14,
      muted,
      500,
      320,
      'right'
    )
  }
  function* renderFrames() {
    for (let i = 0; i < frames; i++) {
      signal?.throwIfAborted()
      now = i / fps
      render(start + now, i / Math.max(1, frames - 1))
      yield Buffer.from(canvas.data())
    }
  }
  return { input: renderFrames(), ticks, stats, W, H, monitor }
}
