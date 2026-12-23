import { textBounds, textLayer } from './paint.js'
import { captionLayout } from './graphics.js'

// Studio paints live subtitles at the track's own depth. The overlay provides
// only the hit target and guides, including during frame-by-frame scrubbing.
export function captionPreview({ stage, p, c, move }) {
  const layer = document.createElement('div')
  layer.className = 'captionOverlay'
  layer.hidden = true
  const canvas = document.createElement('canvas')
  const scale = p.studio ? Math.min(1, 1920 / Math.max(p.width, p.height)) : 1
  const w = (canvas.width = Math.round(p.width * scale))
  const h = (canvas.height = Math.round(p.height * scale))
  const ctx = canvas.getContext('2d')
  const handle = document.createElement('div')
  handle.className = 'editableCaption'
  handle.tabIndex = 0
  handle.role = 'group'
  handle.title = '拖动字幕，方向键微调，按住 Shift 加快'
  handle.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight ArrowUp ArrowDown')
  if (p.studio) layer.append(handle)
  else layer.append(canvas, handle)
  stage.append(layer)

  let cue,
    box,
    drag,
    destroyed = false
  const pct = (n) => n * 100 + '%'
  function layout(x, y) {
    return p.studio
      ? captionLayout(ctx, cue.text, w, h, x, y)
      : textBounds(ctx, { ...c, ...cue, x, y }, w, h)
  }
  function paint() {
    box = layout(cue.x, cue.y)
    Object.assign(handle.style, {
      left: pct(box.left / w),
      top: pct(box.top / h),
      width: pct(box.width / w),
      height: pct(box.height / h),
    })
    handle.setAttribute('aria-label', '字幕「' + cue.text + '」，' + handle.title)
    if (!p.studio) {
      ctx.clearRect(0, 0, w, h)
      textLayer(ctx, { ...c, ...cue }, w, h)
      return
    }
  }

  function place(x, y) {
    const pos = layout(Math.max(0, Math.min(1, x)), Math.max(0, Math.min(1, y)))
    move(pos.x / w, pos.y / h)
  }
  function release() {
    if (!drag) return
    const id = drag.id
    drag = null
    layer.classList.remove('captionCentered', 'captionDragging')
    if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id)
  }
  function cancel() {
    if (!drag) return
    const { x, y } = drag
    release()
    move(x, y)
  }
  handle.onpointerdown = (event) => {
    if (event.button !== 0 || drag) return
    event.preventDefault()
    handle.focus({ preventScroll: true })
    handle.setPointerCapture(event.pointerId)
    drag = { id: event.pointerId, x: box.x / w, y: box.y / h, startX: event.clientX, startY: event.clientY }
    layer.classList.add('captionDragging')
  }
  handle.onpointermove = (event) => {
    if (drag?.id !== event.pointerId) return
    const { width, height } = stage.getBoundingClientRect()
    if (!width || !height) return
    const x = drag.x + (event.clientX - drag.startX) / width
    const y = drag.y + (event.clientY - drag.startY) / height
    const centered = !event.altKey && Math.abs(x - 0.5) * width < 4
    layer.classList.toggle('captionCentered', centered)
    place(centered ? 0.5 : x, y)
  }
  handle.onpointerup = handle.onlostpointercapture = (event) => {
    if (drag?.id === event.pointerId) release()
  }
  handle.onpointercancel = cancel
  handle.onkeydown = (event) => {
    if (event.key === 'Escape' && drag) {
      event.stopPropagation()
      cancel()
      return
    }
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
    if (!dir || event.metaKey || event.ctrlKey || event.altKey) return
    event.preventDefault()
    event.stopPropagation()
    const step = event.shiftKey ? 10 : 1
    place(box.x / w + (step * dir[0]) / p.width, box.y / h + (step * dir[1]) / p.height)
  }
  function hide() {
    release()
    layer.hidden = true
  }
  // Stage media ignore pointer events. A full-frame primary above the caption
  // must not leave a hidden drag target blocking ordinary frame selection.
  function behindPrimary() {
    if (!p.studio) return false
    const primary = stage.querySelector('[data-live-track="v1"]:not([hidden])')
    return (
      primary &&
      Number(primary.style.opacity) === 1 &&
      Number(primary.style.zIndex) > Number(stage.style.getPropertyValue('--caption-z'))
    )
  }
  return {
    sync(frame, play, values = {}) {
      if (destroyed) return
      if (play || frame < c.at || frame >= c.at + c.frames || behindPrimary()) return hide()
      layer.hidden = false
      cue = {
        ...values,
        id: c.id,
        start: 0,
        text: values.text ?? c.text,
        x: values.x ?? (values.reset ? undefined : c.x),
        y: values.y ?? (values.reset ? undefined : c.y),
      }
      paint()
    },
    destroy() {
      destroyed = true
      hide()
      layer.remove()
    },
  }
}
