import { sceneLang } from './scene.js'
import { sceneEngine } from './scene-render.js'
import { fps, time } from './core.js'
import { drawTitles, titleState } from './graphics.js'

// Keep the published plan immutable while the inspector previews a local edit.
// A visual layer's audio is intentionally silent, just as in layerGraph().
function liveComposition(p, draft) {
  const source = p.edit
  const storyboard = { scenes: [], ...source.storyboard }
  if (!storyboard.style || storyboard.style === 'plain') storyboard.style = 'captions'
  const edit = { ...source, storyboard }
  const target = draft && p.clips.find((c) => c.id === draft.id)
  const values = draft?.values || {}
  const index = target?.metadata?.index
  if (target?.type === 'caption') {
    edit.captions = source.captions.map((cue, i) => {
      if (i !== index && !values.all) return cue
      const next = { ...cue }
      if (values.reset) {
        delete next.x
        delete next.y
      } else {
        if (Number.isFinite(values.x)) next.x = values.x
        if (Number.isFinite(values.y)) next.y = values.y
      }
      if (i === index && values.text != null) next.text = values.text.trim().replace(/\s+/gu, ' ')
      return next
    })
  } else if (target?.type === 'title') {
    storyboard.scenes = storyboard.scenes.map((scene, i) =>
      i !== index
        ? scene
        : {
            ...scene,
            title: values.text ?? scene.title,
            kind: values.kind ?? scene.kind,
            highlight: values.highlight ?? scene.highlight,
            lines: values.lines ?? scene.lines,
          }
    )
  }
  const assets = new Map(p.assets.map((a) => [a.id, a]))
  const lanes = new Map()
  const hidden = new Set(p.tracks.filter((t) => t.hidden).map((t) => t.id))
  if (hidden.has('title')) storyboard.scenes = []
  if (hidden.has('sub')) edit.captions = []
  const add = (clip, asset) => {
    if (!asset?.file || hidden.has(clip.track)) return
    const picture = clip.track.startsWith('v')
    const kind = !picture ? 'audio' : asset.kind === 'image' ? 'img' : 'video'
    const row = {
      clip,
      asset,
      kind,
      file: asset.file,
      end: clip.at + clip.frames,
      shift: (clip.from || 0) - clip.at,
      audible: !picture || (clip.track === 'v1' && asset.audio !== false),
    }
    if (!lanes.has(clip.track)) lanes.set(clip.track, [])
    lanes.get(clip.track).push(row)
  }
  // A scene bound to an overlay replaces just its visual source. Keep its
  // track slot and every unrelated native picture, caption and audio clip.
  const art = source.liteScene ? sceneLang.read(source.liteScene) : null
  const replaced = new Set(
    art
      ? sceneEngine
          .planes(art, p.clips, fps(p.rate))
          .filter((g) => g.track !== 'free')
          .flatMap((g) => g.scenes.filter((s) => s.opts.overlay !== true).map((s) => s.opts.clip))
      : []
  )
  for (const clip of p.clips) {
    if (replaced.has(clip.id)) {
      if (!lanes.has(clip.track)) lanes.set(clip.track, [])
      continue
    }
    if (!/^[va]\d+$/.test(clip.track)) continue
    const c = clip === target ? { ...clip, ...values } : clip
    if (clip === target && !values.fit && ['x', 'y', 'scale'].some((k) => k in values)) c.fit = 'pip'
    add(c, assets.get(clip.asset))
  }
  // A moved caption may cross other cues during a drag. The renderer searches
  // by start time, while the inspector indexes the original unsorted list.
  if (edit.captions.some((c, i, rows) => i > 0 && rows[i - 1].start > c.start))
    edit.captions = edit.captions.slice().sort((a, b) => a.start - b.start)
  const music = target?.track === 'score' ? values.music : undefined
  const file =
    music && Object.hasOwn(p.soundtracks || {}, music)
      ? p.soundtracks[music]
      : music === 'off'
        ? null
        : p.soundtrack
  if (file)
    add(
      {
        id: 'soundtrack',
        track: 'soundtrack',
        at: 0,
        from: 0,
        frames: p.frames,
        gain: (target?.track === 'score' ? values.gain : undefined) ?? edit.musicGain ?? 1,
      },
      { kind: 'audio', file }
    )
  for (const list of lanes.values()) list.sort((a, b) => a.clip.at - b.clip.at)
  // The timeline starts with the topmost track.
  const visual = (id) => id === 'sub' || id === 'title' || /^v\d+$/.test(id)
  const order = [...new Set([...(edit.trackOrder || []), 'sub', 'title', 'v1'])].filter(visual)
  // A drag can create a temporary picture lane before Studio has published
  // its order. Insert the lane above the nearest lower one, preserving all
  // existing user-defined positions, including hidden slots.
  const height = (id) => Number(id.slice(1))
  for (const id of [...lanes.keys()].filter(visual).sort((a, b) => height(a) - height(b))) {
    if (order.includes(id)) continue
    const before = order.findIndex((key) => height(key) < height(id))
    order.splice(before < 0 ? order.length : before, 0, id)
  }
  // Reserve +1 for the persistent V1 canvas, foregrounds and subtitle guides.
  // A V1-bound or timed scene needs its own +2 slot below the first text
  // plane, even when the video decoder creates its canvas after the artwork.
  const z = Object.fromEntries(order.map((id, i) => [id, (order.length - i) * 3]))
  const text = [z.title, z.sub].filter((n) => n > z.v1)
  z.free = text.length ? Math.min(...text) - 1 : Math.max(...Object.values(z)) + 2
  return { lanes, edit, rate: fps(p.rate), z }
}

// Position the fitted content, including the unused portion of a PiP box, at
// the same anchor as FFmpeg. The camera crop applies only to the primary shot.
function liveGeometry(c, zoom) {
  const primary = c.track === 'v1',
    pip = !primary && c.fit === 'pip'
  return {
    scale: primary ? zoom : pip ? (c.scale ?? 0.36) : 1,
    x: pip ? (c.x ?? 0.96) : 0.5,
    y: primary ? 0.4 : pip ? (c.y ?? 0.08) : 0.5,
    cover: primary || (c.fit ?? 'cover') === 'cover',
    alpha: c.opacity ?? 1,
  }
}

function drawMedia(ctx, n, box, w, h) {
  const sourceW = n.videoWidth || n.naturalWidth,
    sourceH = n.videoHeight || n.naturalHeight
  if (!(sourceW && sourceH)) return false
  const fit = (box.cover ? Math.max : Math.min)(w / sourceW, h / sourceH) * box.scale
  const width = sourceW * fit,
    height = sourceH * fit
  ctx.globalAlpha = box.alpha
  ctx.drawImage(n, (w - width) * box.x, (h - height) * box.y, width, height)
  return true
}

export function livePlayer({ stage, titles, media, toast, artwork }) {
  const pool = new Set(),
    urls = new Map(),
    notices = new Set()
  const context = titles.getContext('2d')
  let project,
    composition,
    draftKey,
    orderKey,
    subtitles,
    frame = 0,
    playing = false,
    muted = true,
    primary,
    picture
  let audio,
    serial = 0,
    lastCue,
    lastEdit,
    lastSize
  function once(key, message) {
    if (notices.has(key)) return
    notices.add(key)
    toast(message)
  }
  function url(file) {
    if (!urls.has(file)) {
      const loading = Promise.resolve().then(() => media(file))
      urls.set(file, loading)
      loading.catch(() => {
        if (urls.get(file) === loading) urls.delete(file)
      })
    }
    return urls.get(file)
  }
  function discard(entry) {
    const n = entry.node
    pool.delete(entry)
    n.onloadedmetadata = n.onloadeddata = n.onseeked = n.onerror = null
    n.pause?.()
    entry.input?.disconnect()
    entry.gain?.disconnect()
    n.removeAttribute('src')
    n.load?.()
    n.remove()
  }
  function create(row) {
    const n = document.createElement(row.kind)
    const entry = { node: n, attempt: 0, file: row.file, track: row.clip.track, kind: row.kind }
    pool.add(entry)
    n.hidden = true
    n.dataset.liveTrack = entry.track
    n.setAttribute('aria-hidden', 'true')
    if (row.kind !== 'img') {
      n.preload = 'auto'
      n.playsInline = true
      n.muted = true
      n.onloadedmetadata = () => sync(entry, true)
      n.onloadeddata = () => {
        n.removeAttribute('poster')
        if (entry === primary) presentPrimary()
      }
      if (entry.track === 'v1')
        n.onseeked = () => {
          if (entry === primary) presentPrimary()
        }
    }
    stage.append(n)
    const fail = () => {
      if (!pool.has(entry)) return
      entry.failed = true
      if (entry === primary && picture) picture.hidden = true
      if (entry.visible) once(row.file, '无法预览 ' + (row.asset.name || '素材'))
    }
    n.onerror = fail
    url(row.file).then((src) => {
      if (!pool.has(entry)) return
      n.src = src
      if (n.readyState >= 1) sync(entry, true)
    }, fail)
    if (entry.track === 'v1' && row.clip.poster) {
      url(row.clip.poster).then(
        (src) => {
          if (pool.has(entry) && !n.readyState) n.poster = src
        },
        () => {}
      )
    }
    return entry
  }

  // The embedded browser can lose a native video surface when switching
  // between the live and pre-seeked decoders. Give V1 one persistent display
  // plane, using the same decoded frame and crop as a frame reference.
  function presentPrimary() {
    if (
      !primary ||
      primary.failed ||
      primary.kind !== 'video' ||
      primary.box.alpha !== 1 ||
      primary.box.scale < 1
    ) {
      if (picture) picture.hidden = true
      return
    }
    const n = primary.node
    const ready = n.readyState >= 2 && !n.seeking && n.videoWidth && n.videoHeight
    if (!picture && !ready) return
    if (!picture) {
      picture = document.createElement('canvas')
      picture.dataset.primaryFrame = ''
      picture.setAttribute('aria-hidden', 'true')
      Object.assign(picture.style, { inset: 0, width: '100%', height: '100%' })
      stage.append(picture)
    }
    picture.style.zIndex = composition.z.v1 + 1
    if (!ready) return
    const ratio = Math.min(1, 1920 / Math.max(project.width, project.height))
    const w = Math.round(project.width * ratio),
      h = Math.round(project.height * ratio)
    if (picture.width !== w) picture.width = w
    if (picture.height !== h) picture.height = h
    const ctx = picture.getContext('2d', { alpha: false })
    try {
      picture.hidden = !ctx || !drawMedia(ctx, n, primary.box, w, h)
    } catch (e) {
      // A decoder reset between readyState and drawImage must not stop the clock.
      if (e.name !== 'InvalidStateError') throw e
      picture.hidden = true
    }
  }

  // Native volume is capped at 100%. Only create a Web Audio graph on an
  // audible play gesture needing boost. It is local to this player instance.
  function level(entry) {
    const n = entry.node
    const value = entry.row.clip.gain
    const gain = Number.isFinite(value) ? Math.max(0, Math.min(2, value)) : 1
    n.muted = muted || !entry.visible || !entry.row.audible || !gain
    if (playing && !n.muted && gain > 1 && !entry.gain && !entry.noBoost) {
      try {
        audio ??= new (window.AudioContext || window.webkitAudioContext)()
        const amp = audio.createGain()
        entry.input = audio.createMediaElementSource(n)
        entry.input.connect(amp)
        amp.connect(audio.destination)
        entry.gain = amp
      } catch {
        entry.noBoost = true
        once('boost', '当前环境的预览音量上限为 100%')
      }
    }
    if (entry.gain) {
      if (playing && !n.muted && audio.state === 'suspended' && !entry.resuming) {
        entry.resuming = audio
          .resume()
          .catch(() => once('audio', '请点击播放以启用声音'))
          .finally(() => {
            entry.resuming = null
          })
      }
      n.volume = 1
      entry.gain.gain.value = gain
    } else n.volume = Math.min(1, gain)
  }
  function sync(entry, force) {
    if (!entry.row || !pool.has(entry) || entry.kind === 'img') return
    const n = entry.node,
      row = entry.row
    const run = playing && entry.visible
    level(entry)
    if (!run && !n.paused) n.pause()
    if (n.readyState < 1) return
    const t = (entry.at + row.shift) / composition.rate
    // Stay just inside the frame so a floating-point seek cannot show its
    // predecessor. During normal playback let the native decoder run freely.
    const drift = t - n.currentTime
    if (
      (force || !run || Math.abs(drift) > 0.14) &&
      (!run || force || !n.seeking) &&
      Math.abs(drift) > 0.003
    )
      n.currentTime = Math.max(0, t + 0.001)
    if (run && n.paused && !entry.blocked) {
      const attempt = ++entry.attempt
      n.play().catch((e) => {
        if (!pool.has(entry) || !entry.visible || entry.attempt !== attempt || e.name === 'AbortError')
          return
        entry.blocked = true
        once('play', '请点击播放以启用声音')
      })
    }
  }
  function park(entry) {
    entry.visible = false
    entry.row = null
    entry.node.hidden = true
    entry.node.pause?.()
    if (entry.kind !== 'img') entry.node.muted = true
  }
  function place(row, visible, zoom) {
    const options = [...pool].filter(
      (e) => e.used !== serial && e.file === row.file && e.track === row.clip.track && e.kind === row.kind
    )
    const entry = options.find((e) => e.shift === row.shift) || options[0] || create(row)
    const n = entry.node
    const changed = entry.shift !== row.shift || (!entry.visible && visible)
    entry.used = serial
    entry.visible = visible
    entry.row = row
    entry.at = visible ? frame : row.clip.at
    entry.shift = row.shift
    entry.force = changed
    n.dataset.clip = row.clip.id
    n.hidden = !visible || row.kind === 'audio'
    if (visible && entry.failed) once(row.file, '无法预览 ' + (row.asset.name || '素材'))
    if (visible && row.kind !== 'audio') {
      if (row.clip.track === 'v1') primary = entry
      const box = liveGeometry(row.clip, zoom)
      const { x, y, scale, cover, alpha } = box
      entry.box = box
      Object.assign(n.style, {
        zIndex: composition.z[entry.track],
        width: scale * 100 + '%',
        height: scale * 100 + '%',
        left: (1 - scale) * x * 100 + '%',
        top: (1 - scale) * y * 100 + '%',
        objectFit: cover ? 'cover' : 'contain',
        objectPosition: x * 100 + '% ' + y * 100 + '%',
        opacity: alpha,
      })
    }
  }
  function planes() {
    const { z, edit } = composition
    titles.style.zIndex = z.title
    stage.style.setProperty('--caption-z', z.sub + 1)
    if (edit.trackOrder?.length) {
      if (!subtitles) {
        subtitles = document.createElement('canvas')
        subtitles.dataset.liveTrack = 'sub'
        subtitles.setAttribute('aria-hidden', 'true')
        stage.append(subtitles)
      }
      subtitles.style.zIndex = z.sub
    } else {
      subtitles?.remove()
      subtitles = undefined
    }
  }
  function paint() {
    const edit = composition.edit
    const t = frame / composition.rate
    const state = titleState(edit, t)
    const size = titles.width + 'x' + titles.height
    const stable = !state.scene && (!state.cue || t - state.cue.start > 0.1)
    if (stable && lastEdit === edit && state.cue === lastCue && size === lastSize) return
    context.clearRect(0, 0, titles.width, titles.height)
    if (subtitles) {
      if (subtitles.width !== titles.width) subtitles.width = titles.width
      if (subtitles.height !== titles.height) subtitles.height = titles.height
      const sub = subtitles.getContext('2d')
      sub.clearRect(0, 0, titles.width, titles.height)
      drawTitles(context, t, titles.width, titles.height, edit, state, undefined, 'title')
      drawTitles(sub, t, titles.width, titles.height, edit, state, undefined, 'sub')
    } else drawTitles(context, t, titles.width, titles.height, edit, state)
    lastCue = state.cue
    lastEdit = stable ? edit : null
    lastSize = size
  }
  function show(p, at, opts = {}) {
    if (project && p.id !== project.id) reset()
    frame = Math.max(0, Math.min(p.frames - 1, Math.floor(at)))
    playing = !!opts.play
    muted = !!opts.muted
    const range = opts.draft?.range
    const partial = range && !['at', 'frames', 'from'].some((k) => k in opts.draft.values)
    const draft =
      partial && !(frame >= range.start && frame < range.end) && !opts.draft.values.all ? null : opts.draft
    const key = draft ? JSON.stringify(draft) : ''
    const order = p.edit.trackOrder?.join(',')
    if (project !== p || key !== draftKey || order !== orderKey) {
      project = p
      draftKey = key
      orderKey = order
      composition = liveComposition(p, draft)
      planes()
    }
    serial++
    primary = null
    const zoom =
      composition.edit.storyboard.shots?.find((s) => s.at <= frame && frame < s.at + s.frames)?.zoom ?? 1
    // Two slots per active source pre-seek discontinuous cuts. Adjacent shots
    // with contiguous source time share a decoder and do not restart playback.
    const main = composition.lanes.get('v1')?.find((r) => r.clip.at <= frame && frame < r.end)
    const covered = main && (main.clip.opacity ?? 1) === 1 && zoom >= 1
    for (const [track, list] of composition.lanes) {
      // The export compositor also omits visual layers behind a full-frame V1.
      if (covered && composition.z[track] < composition.z.v1) continue
      const row = list.find((r) => r.clip.at <= frame && frame < r.end)
      if (row) place(row, true, zoom)
      const warm = list.find(
        (r) =>
          r.clip.at > frame &&
          (r.clip.track === 'v1' || r.clip.at - frame <= composition.rate * 2.5) &&
          (!row || row.file !== r.file || row.shift !== r.shift)
      )
      if (warm) place(warm, false, zoom)
    }
    for (const entry of pool) if (entry.used !== serial && entry.row) park(entry)
    for (const entry of pool)
      if (entry.used === serial) {
        if (opts.force) entry.blocked = false
        sync(entry, entry.force || !!opts.force)
      }
    // Bound retained decoders when scrubbing through a large material bin.
    if (pool.size > 12) {
      for (const entry of [...pool].sort((a, b) => a.used - b.used)) {
        if (pool.size <= 12 || entry.used === serial) break
        discard(entry)
      }
    }
    presentPrimary()
    paint()
    artwork?.(frame, composition.z, p.clips)
  }
  function pause() {
    playing = false
    for (const entry of pool) entry.node.pause?.()
  }
  function reset() {
    pause()
    picture?.remove()
    picture = undefined
    for (const entry of pool) discard(entry)
    audio?.close().catch(() => {})
    audio = project = composition = primary = lastEdit = lastCue = undefined
    frame = 0
    urls.clear()
    notices.clear()
    subtitles?.remove()
    subtitles = undefined
    titles.style.zIndex = ''
    stage.style.removeProperty('--caption-z')
    context.clearRect(0, 0, titles.width, titles.height)
  }
  function currentFrame() {
    const n = primary?.node
    if (!playing || !n || n.readyState < 2 || n.seeking) return frame
    const actual = Math.floor(n.currentTime * composition.rate + 1e-6) - primary.shift
    return Math.min(primary.row.end - 1, Math.max(primary.row.clip.at, actual))
  }
  // Capture visible media and typography only. A scrub, draft change, version
  // update or playback while waiting invalidates the request.
  async function snapshot() {
    const scene = composition,
      at = frame
    const layers = [...pool].filter((e) => e.visible && e.box)
    if (!scene || !layers.length || !primary) return
    const until = performance.now() + 8000
    const ready = ({ node: n, kind }) =>
      kind === 'img' ? n.naturalWidth > 0 : n.readyState >= 2 && !n.seeking
    while (!playing && scene === composition && frame === at && performance.now() < until) {
      if (layers.some((e) => e.failed || !pool.has(e))) return
      if (layers.every(ready)) {
        const out = document.createElement('canvas')
        const ratio = Math.min(1, 960 / Math.max(project.width, project.height))
        const w = (out.width = Math.round(project.width * ratio)),
          h = (out.height = Math.round(project.height * ratio))
        const ctx = out.getContext('2d')
        ctx.fillStyle = 'black'
        ctx.fillRect(0, 0, w, h)
        const stack = [...layers, { track: 'title', node: titles }]
        if (subtitles) stack.push({ track: 'sub', node: subtitles })
        for (const node of stage.querySelectorAll?.('.art-plane') || [])
          stack.push({ node, z: Number(node.style.zIndex) })
        stack.sort((a, b) => (a.z ?? scene.z[a.track]) - (b.z ?? scene.z[b.track]))
        for (const { node: n, box } of stack) {
          if (!box) {
            ctx.globalAlpha = Number(n.style.opacity || 1)
            ctx.drawImage(n, 0, 0, w, h)
            continue
          }
          if (!drawMedia(ctx, n, box, w, h)) return
        }
        return out.toDataURL('image/jpeg', 0.91)
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  // Reuse the renderer's measured text, including animated transforms and
  // subtitle suppression. No text detection on pixels baked into the video.
  function pickText(x, y) {
    if (!composition || playing) return
    const { edit, z, rate } = composition
    const t = frame / rate
    const state = titleState(edit, t)
    if (!state.cue && !state.scene) return
    const { width, height } = titles
    const surface = document.createElement('canvas')
    surface.width = surface.height = 1
    const ctx = surface.getContext('2d')
    for (const track of ['sub', 'title'].sort((a, b) => z[b] - z[a])) {
      const caption = track === 'sub'
      const item = caption ? state.cue : state.scene
      if (!item || z[track] < z.v1) continue
      let hit
      drawTitles(
        ctx,
        t,
        width,
        height,
        edit,
        state,
        (_, left, top, w, h, text, size) => {
          if (x * width < left || x * width > left + w || y * height < top || y * height > top + h) return
          const line = caption || item.title === text ? -1 : item.lines?.indexOf(text)
          if (!caption && !(line >= 0) && !item.title?.includes(text)) return
          hit = {
            track,
            cue: caption ? item.id : item.cue,
            key: line >= 0 ? 'line' + line : 'text',
            bounds: {
              x: (left + w / 2) / width,
              y: (top + h / 2) / height,
              width: w / width,
              size: size / height,
            },
          }
        },
        track
      )
      if (hit) return hit
    }
  }
  return { show, pause, reset, currentFrame, snapshot, pickText, depth: () => composition?.z }
}

// Keep the bin clock independent. Publish in/out changes on commit, not
// during playback, metadata loads, or every pointer move.
export function sourceMonitor({ $, make, setMedia, waveform, icon, toast, restore, onRange }) {
  const root = $('source')
  const surface = $('sourceMedia')
  const slider = $('sourceSeek')
  const strip = $('sourceTrim')
  const bounds = $('sourceBounds')
  let current
  // Both marks include the frame displayed under the source playhead. Convert
  // to the timeline's half-open frame range only at the drag boundary.
  function range(assetId) {
    if (!current || current.id !== assetId || !current.frames) return null
    const { first, last, frames } = current
    if (first == null && last == null) return null
    const from = first ?? 0
    return { from, frames: (last ?? frames - 1) + 1 - from }
  }
  function updateRange() {
    const { id, first, last, frames, clock } = current
    const a = first ?? 0,
      b = last ?? frames - 1
    const chosen = !!range(id)
    if (frames) onRange?.(id, range(id))
    strip.classList.toggle('marked', chosen)
    $('sourceMarkIn').disabled = $('sourceMarkOut').disabled = !frames
    $('sourceMarkIn').setAttribute('aria-pressed', String(first != null))
    $('sourceMarkOut').setAttribute('aria-pressed', String(last != null))
    $('sourceClear').disabled = !chosen
    $('sourceDuration').textContent = frames ? time(b + 1 - a, clock) : '–'
    $('sourceDuration').title = chosen
      ? time(a, clock) + ' – ' + time(b + 1, clock) + ' · 拖动选段到时间线'
      : '拖动完整素材到时间线'
    $('sourceRange').title = chosen ? '拖动选段到时间线' : '拖动完整素材到时间线'
    bounds.style.setProperty('--start', (frames ? (a / frames) * 100 : 0) + '%')
    bounds.style.setProperty('--end', (frames ? ((b + 1) / frames) * 100 : 100) + '%')
    for (const [name, value, min, max] of [
      ['sourceIn', a, 0, b],
      ['sourceOut', b, a, frames - 1],
    ]) {
      const grip = $(name)
      grip.setAttribute('aria-disabled', String(!frames))
      grip.setAttribute('aria-valuemin', String(min))
      grip.setAttribute('aria-valuemax', String(Math.max(0, max)))
      grip.setAttribute('aria-valuenow', String(Math.max(0, value)))
      grip.title = (name === 'sourceIn' ? '入点' : '出点') + (frames ? ' · ' + time(value, clock) : '')
      grip.setAttribute('aria-valuetext', grip.title)
    }
  }
  function mark(action) {
    if (!current?.frames) return
    const { node, frames, rate } = current
    // Browsers can truncate seek timestamps to microseconds (e.g. 30000/1001).
    const at = Math.min(frames - 1, Math.max(0, Math.floor((node.currentTime + 0.000001) * rate)))
    if (action === 'in') {
      current.first = at
      if (at > current.last) current.last = undefined
    } else if (action === 'out') {
      current.last = at
      if (at < current.first) current.first = undefined
      if (current.first != null) node.pause()
    } else {
      if (action === 'clear' || action === 'clearIn') current.first = undefined
      if (action === 'clear' || action === 'clearOut') current.last = undefined
    }
    updateRange()
  }
  $('sourceMarkIn').onclick = (e) => mark(e.altKey ? 'clearIn' : 'in')
  $('sourceMarkOut').onclick = (e) => mark(e.altKey ? 'clearOut' : 'out')
  $('sourceClear').onclick = () => mark('clear')
  for (const [side, key] of [
    ['sourceIn', 'first'],
    ['sourceOut', 'last'],
  ]) {
    const grip = $(side)
    function adjust(to) {
      const { node, rate, first, last, frames } = current
      // Handles stop at each other. A one-frame selection remains valid.
      const min = key === 'first' ? 0 : (first ?? 0)
      const max = key === 'last' ? frames - 1 : (last ?? frames - 1)
      node.pause()
      current[key] = Math.min(max, Math.max(min, to))
      node.currentTime = current[key] / rate
      updateRange()
    }
    grip.onkeydown = (e) => {
      if (!current?.frames) return
      const n = e.shiftKey ? 10 : 1
      const at = Number(grip.getAttribute('aria-valuenow'))
      const next = { ArrowLeft: at - n, ArrowRight: at + n, Home: 0, End: current.frames - 1 }[e.key]
      if (next == null) return
      e.preventDefault()
      e.stopPropagation()
      adjust(next)
    }
    grip.onpointerdown = (e) => {
      if (!current?.frames || e.button !== 0 || !e.isPrimary) return
      const width = bounds.getBoundingClientRect().width
      if (!width) return
      e.preventDefault()
      e.stopPropagation()
      const entry = current
      const at = Number(grip.getAttribute('aria-valuenow'))
      grip.focus({ preventScroll: true })
      if (e.isTrusted) grip.setPointerCapture(e.pointerId)
      grip.onpointermove = (ev) => {
        if (current !== entry || ev.pointerId !== e.pointerId) return
        adjust(at + Math.round(((ev.clientX - e.clientX) * entry.frames) / width))
      }
      grip.onpointerup =
        grip.onpointercancel =
        grip.onlostpointercapture =
          (ev) => {
            if (ev.pointerId === e.pointerId)
              grip.onpointermove =
                grip.onpointerup =
                grip.onpointercancel =
                grip.onlostpointercapture =
                  null
          }
    }
  }
  function close(redraw = true) {
    if (!current) return
    const { node, card, events, tick } = current
    current = null
    events.abort()
    cancelAnimationFrame(tick)
    node.pause?.()
    node.removeAttribute('src')
    node.load?.()
    surface.replaceChildren()
    delete $('sourceRange').dataset.sourceDrag
    delete $('sourceDuration').dataset.sourceDrag
    card.querySelector('.cover').setAttribute('aria-pressed', 'false')
    root.hidden = slider.hidden = strip.hidden = true
    $('stage').hidden = $('pickFrame').hidden = false
    for (const id of ['prev', 'play', 'next']) $(id).disabled = false
    icon($('play'), 'play')
    if (redraw) restore()
  }
  function toggle() {
    const node = current?.node
    if (!node?.play) return
    if (!node.paused) return node.pause()
    const { first, last, rate } = current
    if (first != null && last != null) {
      const frame = Math.floor(node.currentTime * rate + 1e-6)
      if (frame < first || frame >= last) node.currentTime = first / rate
    }
    node.play().catch((e) => {
      if (node === current?.node && e.name !== 'AbortError') toast('素材暂时无法播放')
    })
  }
  function step(by) {
    if (!current || slider.hidden || slider.disabled) return
    const { node, rate } = current
    node.pause()
    node.currentTime = Math.max(
      0,
      Math.min(node.duration, (Math.round(node.currentTime * rate) + by) / rate)
    )
  }
  function open(asset, card, rate, muted, restored) {
    if (current?.card === card) return
    close(false)
    const image = asset.kind === 'image'
    const audio = asset.kind === 'audio'
    const node = make(surface, image ? 'img' : asset.kind)
    const events = new AbortController()
    const listen = (name, fn) => node.addEventListener(name, fn, { signal: events.signal })
    const entry = (current = { card, node, events, id: asset.id, frames: 0, clock: rate, rate: fps(rate) })
    card.querySelector('.cover').setAttribute('aria-pressed', 'true')
    root.hidden = false
    $('stage').hidden = $('pickFrame').hidden = true
    slider.hidden = strip.hidden = image
    slider.disabled = true
    slider.value = 0
    slider.style.setProperty('--played', '0%')
    slider.step = String(1 / entry.rate)
    $('time').textContent = image ? '' : time(0, rate)
    $('total').textContent = !image && asset.frames ? '/ ' + time(asset.frames, rate) : ''
    for (const id of ['prev', 'play', 'next']) $(id).disabled = image
    if (!image) {
      $('sourceRange').dataset.sourceDrag = asset.id
      $('sourceDuration').dataset.sourceDrag = asset.id
      updateRange()
    }
    listen('error', () => {
      close()
      toast('无法预览 ' + asset.name)
    })
    if (!audio) {
      node.dataset.sourceDrag = asset.id
      node.draggable = false
      listen(image ? 'load' : 'loadedmetadata', () => {
        const ratio = image ? node.naturalWidth / node.naturalHeight : node.videoWidth / node.videoHeight
        if (ratio > 0) node.style.setProperty('--source-width', ratio * 100 + 'cqh')
      })
    }
    if (image) node.alt = asset.name
    else {
      node.playsInline = true
      node.muted = muted
      node.preload = 'auto'
      if (audio) {
        const wrap = make(surface, 'div', 'sourceAudio')
        wrap.dataset.sourceDrag = asset.id
        make(wrap, 'div', 'truncate', asset.name)
        if (asset.wave) waveform(wrap, asset, '#67dacc')
        wrap.onclick = toggle
      } else {
        node.onclick = toggle
        // Motion overlays often begin on a fully transparent frame. Keep
        // the bin cover visible until the user starts or scrubs the clip.
        const cover = card.querySelector('.cover img')
        if (cover) {
          const showCover = () => {
            if (node.paused && !node.currentTime && (asset.type === 'motion' || !node.readyState))
              node.poster = cover.src
          }
          if (cover.src) showCover()
          else cover.addEventListener('load', showCover, { once: true, signal: events.signal })
          const clearCover = () => node.removeAttribute('poster')
          if (asset.type !== 'motion') listen('loadeddata', clearCover)
          listen('play', clearCover)
          listen('seeking', clearCover)
        }
      }
      function syncTime() {
        const seconds = node.currentTime
        slider.value = String(seconds)
        slider.style.setProperty('--played', (seconds / node.duration || 0) * 100 + '%')
        $('time').textContent = time(seconds * entry.rate, rate)
      }
      function tick() {
        if (entry.first != null && entry.last != null && node.currentTime * entry.rate >= entry.last + 1) {
          node.pause()
          node.currentTime = entry.last / entry.rate
        }
        syncTime()
        if (!node.paused) entry.tick = requestAnimationFrame(tick)
      }
      listen('loadedmetadata', () => {
        if (!Number.isFinite(node.duration)) return
        entry.frames =
          Number.isSafeInteger(asset.frames) && asset.frames > 0
            ? asset.frames
            : Math.max(1, Math.round(node.duration * entry.rate))
        if (restored?.frames && (restored.from || restored.frames !== entry.frames)) {
          entry.first = restored.from
          entry.last = restored.endExclusive - 1
          node.currentTime = entry.first / entry.rate
        }
        updateRange()
        slider.max = String(node.duration)
        slider.disabled = false
        $('total').textContent = '/ ' + time(node.duration * entry.rate, rate)
      })
      listen('seeking', syncTime)
      listen('timeupdate', syncTime)
      listen('play', () => {
        icon($('play'), 'pause')
        cancelAnimationFrame(entry.tick)
        tick()
      })
      listen('pause', () => {
        cancelAnimationFrame(entry.tick)
        icon($('play'), 'play')
        syncTime()
      })
    }
    setMedia(node, asset.file)
  }
  slider.oninput = () => {
    if (current && !slider.disabled) current.node.currentTime = slider.valueAsNumber
  }
  // Capture before the timeline starts a gesture so the very first click
  // still selects, seeks or trims. The source transport stays interactive.
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!current || e.button !== 0) return
      if (e.target.closest('#assets .asset, .library .heading, .inspector, #toggleLibrary, dialog')) return
      if (e.target.closest('#sourceMedia > *, #sourceTrim, .transport button, #timelineResize')) return
      close()
    },
    true
  )
  return {
    open,
    close,
    toggle,
    step,
    mark,
    range,
    pause() {
      current?.node.pause?.()
    },
    setMuted(value) {
      if (current) current.node.muted = value
    },
    get active() {
      return !!current
    },
  }
}
