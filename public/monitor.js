// Immediate draft playback uses the original media and the same frame map as
// FFmpeg. A verified render switches back to one conventional MP4.
export function monitor(video, bin) {
  const screen = document.getElementById('mixScreen'),
    mounted = new Map()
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
  function syncBox() {
    if (!meta) return
    const scale = Math.min(
      screen.parentNode.clientWidth / meta.width,
      screen.parentNode.clientHeight / meta.height
    )
    screen.style.width = meta.width * scale + 'px'
    screen.style.height = meta.height * scale + 'px'
  }
  new ResizeObserver(syncBox).observe(screen.parentNode)
  function place(time) {
    const index = Math.floor(time * meta.fps + 0.00001)
    if (lastFrame === index && !video.paused && !video.seeking) return
    lastFrame = index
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
    span = null
    meta = metadata
    notify = listener
    screen.hidden = !edit
    video.volume = 1
    if (edit) syncBox()
  }
  video.addEventListener('play', () => {
    if (edit && current >= (edit.frames - 1) / meta.fps) seek(0)
    tick()
  })
  video.addEventListener('pause', () => {
    for (const n of mounted.values()) n.pause?.()
  })
  video.addEventListener('volumechange', () => {
    if (edit) place(current)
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
  return { start, seek, time: () => (edit ? current : video.currentTime || 0), active: () => !!edit }
}
