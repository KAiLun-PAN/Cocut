import { drawTitles } from './graphics.js'
// Immediate draft playback uses the original media and the same frame map as
// FFmpeg. A verified render switches back to one conventional MP4.
export function monitor(video, bin) {
  const screen = document.getElementById('mixScreen'),
    mounted = new Map()
  const letters = document.createElement('canvas')
  letters.className = 'draftTitles'
  screen.append(letters)
  const ctx = letters.getContext('2d')
  const bed = new Audio()
  let soundtrack = '',
    worker,
    waiting
  function playScore() {
    if (!bed.src || !edit) return
    const time = Math.max(0, current)
    if (Math.abs(bed.currentTime - time) > (video.paused ? 0.008 : 0.085)) bed.currentTime = time
    bed.muted = video.muted
    bed.volume = edit.ambience
      ? 1
      : edit.storyboard?.music === 'scenic' && edit.storyboard?.voice !== 'studio'
        ? 0.86
        : 1
    if (video.paused) {
      if (!bed.paused) bed.pause()
    } else if (bed.paused && !bed.ended) bed.play().catch(() => {})
  }
  function syncScore() {
    const board = edit?.storyboard
    const score =
      board && (board.music !== 'off' || board.sounds.length)
        ? {
            duration: edit.frames / meta.fps,
            music: board.music,
            sounds: board.sounds,
            ambient: !!edit.ambience,
          }
        : null
    const key = JSON.stringify(score)
    if (key === soundtrack) return
    soundtrack = key
    clearTimeout(waiting)
    worker?.terminate()
    worker = null
    bed.pause()
    if (bed.src) {
      URL.revokeObjectURL(bed.src)
      bed.removeAttribute('src')
      bed.load()
    }
    if (!score) return
    waiting = setTimeout(() => {
      const w = (worker = new Worker(new URL('audio-worker.js', import.meta.url), { type: 'module' }))
      w.onmessage = ({ data }) => {
        if (worker !== w) return
        bed.src = URL.createObjectURL(new Blob([data], { type: 'audio/wav' }))
        bed.onloadedmetadata = playScore
        w.terminate()
        worker = null
      }
      w.postMessage(score)
    }, 160)
  }
  function setTitles() {
    const story = edit?.storyboard
    letters.hidden = !story || (!story.scenes.length && story.style === 'plain')
    if (!letters.hidden) {
      const k = Math.min(1, 1280 / Math.max(meta.width, meta.height))
      letters.width = Math.round(meta.width * k)
      letters.height = Math.round(meta.height * k)
      paintAt(current)
    }
  }
  function paintAt(t) {
    if (letters.hidden) return
    ctx.clearRect(0, 0, letters.width, letters.height)
    drawTitles(ctx, t, letters.width, letters.height, edit)
  }
  function reviseTitles(next) {
    if (!edit) return
    edit = next
    lastFrame = -1
    setTitles()
    syncScore()
  }
  let edit,
    meta,
    current = 0,
    span,
    frameId,
    notify,
    pending = null,
    lastFrame = -1
  const clamp = (v, max) => Math.max(0, Math.min(v, max))
  function clear() {
    for (const node of mounted.values()) {
      node.pause?.()
      node.remove()
    }
    mounted.clear()
  }
  function resetZoom() {
    for (const k of ['width', 'height', 'transform', 'transformOrigin', 'clipPath']) video.style[k] = ''
  }
  function syncBox() {
    if (!meta) return
    const scale = Math.min(
      screen.parentNode.clientWidth / meta.width,
      screen.parentNode.clientHeight / meta.height
    )
    screen.style.width = meta.width * scale + 'px'
    screen.style.height = meta.height * scale + 'px'
    if (edit && +video.dataset.zoom > 1) {
      video.style.width = screen.style.width
      video.style.height = screen.style.height
    }
  }
  new ResizeObserver(syncBox).observe(screen.parentNode)
  function place(time) {
    const index = Math.floor(time * meta.fps + 0.00001)
    if (lastFrame === index && !video.paused && !video.seeking) return
    lastFrame = index
    paintAt(time)
    playScore()
    const lens = edit.storyboard?.shots?.find((s) => index >= s.at && index < s.at + s.frames)
    const zoom = lens?.zoom ?? 1
    if (video.dataset.zoom !== String(zoom)) {
      video.dataset.zoom = String(zoom)
      if (zoom === 1) resetZoom()
      else {
        const inset = (1 - 1 / zoom) * 100
        Object.assign(video.style, {
          width: screen.style.width,
          height: screen.style.height,
          transformOrigin: '50% 40%',
          transform: 'scale(' + zoom + ')',
          clipPath:
            'inset(' + inset * 0.4 + '% ' + inset * 0.5 + '% ' + inset * 0.6 + '% ' + inset * 0.5 + '%)',
        })
      }
    }
    const active = new Set()
    for (const clip of edit.layers || []) {
      if (index < clip.at || index >= clip.at + clip.frames) continue
      const item = bin.getItem(clip.asset, clip.revision)
      if (!item?.revision) continue
      const key = clip.id + '-' + item.revision
      const picture = clip.track.startsWith('v')
      active.add(key)
      let node = mounted.get(key)
      if (!node) {
        node = document.createElement(picture ? (item.kind === 'image' ? 'img' : 'video') : 'audio')
        node.playsInline = true
        node.preload = 'auto'
        node.muted = picture || video.muted
        node.src = bin.url(item)
        screen.append(node)
        mounted.set(key, node)
        if (picture) {
          const pip = clip.fit === 'pip',
            s = pip ? (clip.scale ?? 0.36) : 1
          const ratio = item.width / item.height / (meta.width / meta.height)
          const w = pip ? s * Math.min(1, ratio) : 1,
            h = pip ? s * Math.min(1, 1 / ratio) : 1
          Object.assign(node.style, {
            objectFit: clip.fit === 'contain' || pip ? 'contain' : 'cover',
            width: 100 * w + '%',
            height: 100 * h + '%',
            left: (1 - w) * (clip.x ?? 0.96) * 100 + '%',
            top: (1 - h) * (clip.y ?? 0.08) * 100 + '%',
            opacity: String(clip.opacity ?? 1),
            zIndex: clip.track === 'v2' ? '0' : '1',
          })
        }
      }
      if (node.tagName !== 'IMG') {
        node.muted = picture || video.muted
        node.volume = Math.min(1, clip.gain ?? 1)
        const dest = Math.max(0, time + (clip.from - clip.at) / meta.fps)
        if (
          (node.readyState === 0 && dest > 0) ||
          Math.abs(node.currentTime - dest) > (video.paused ? 0.01 : 0.11)
        )
          node.currentTime = dest
        if (video.paused) {
          if (!node.paused) node.pause()
        } else if (node.paused && !node.ended) node.play().catch(() => {})
      }
    }
    for (const [key, node] of mounted)
      if (!active.has(key)) {
        node.pause?.()
        node.remove()
        mounted.delete(key)
      }
  }
  function seek(t) {
    if (!edit) {
      video.currentTime = t
      return
    }
    current = clamp(t, (edit.frames - 1) / meta.fps)
    span = edit.spans.findLast((s) => s.at <= current * meta.fps + 0.00001) || edit.spans[0]
    const target = (span.from - span.at) / meta.fps + current
    pending = target
    video.volume = Math.min(1, span.gain ?? 1)
    video.currentTime = target
    place(current)
  }
  function sample() {
    if (!edit || !span) return video.currentTime || 0
    if (pending !== null) {
      if (video.seeking || Math.abs(video.currentTime - pending) > 0.15) return current
      pending = null
    }
    const t = video.currentTime
    if (t >= span.to / meta.fps - 0.0005 && !video.paused) {
      const after = span.at + span.to - span.from
      if (after >= edit.frames) {
        video.pause()
        seek((edit.frames - 1) / meta.fps)
      } else seek(after / meta.fps)
    } else {
      current = clamp(t + (span.at - span.from) / meta.fps, edit.duration)
      place(current)
    }
    return current
  }
  function tick() {
    cancelAnimationFrame(frameId)
    if (!edit) return
    sample()
    notify?.()
    if (!video.paused) frameId = requestAnimationFrame(tick)
  }
  function start(timeline, metadata, listener) {
    cancelAnimationFrame(frameId)
    clear()
    pending = null
    lastFrame = -1
    edit = timeline
    resetZoom()
    delete video.dataset.zoom
    span = null
    meta = metadata
    notify = listener
    screen.hidden = !edit
    video.volume = 1
    setTitles()
    syncScore()
    if (edit) syncBox()
  }
  video.addEventListener('play', () => {
    if (edit && current >= (edit.frames - 1) / meta.fps) seek(0)
    tick()
  })
  video.addEventListener('pause', () => {
    bed.pause()
    for (const n of mounted.values()) n.pause?.()
  })
  video.addEventListener('volumechange', () => {
    if (edit) {
      lastFrame = -1
      place(current)
    }
  })
  video.addEventListener('ended', () => {
    if (!edit || !span) return
    const next = span.at + span.to - span.from
    if (next < edit.frames) {
      seek(next / meta.fps)
      video.play().catch(() => {})
    }
  })
  video.addEventListener('seeked', () => {
    if (edit) tick()
  })
  return {
    reviseTitles,
    start,
    seek,
    time: () => (edit ? current : video.currentTime || 0),
    active: () => !!edit,
  }
}
