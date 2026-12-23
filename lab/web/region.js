import { normalizedRegion } from './core.js'

// Apply the same crop to the composited JPEG in the editor and the local MCP
// reader. Never screenshot the UI, the selection outline or another frame.
export function cropFrame(canvas, image, region) {
  const { x, y, width, height } = normalizedRegion(region)
  const w = image.naturalWidth || image.width
  const h = image.naturalHeight || image.height
  if (!(w > 0 && h > 0)) throw Error('没有可用的画面')
  const left = Math.min(w - 1, Math.round(x * w))
  const top = Math.min(h - 1, Math.round(y * h))
  const cw = (canvas.width = Math.max(1, Math.round((x + width) * w) - left))
  const ch = (canvas.height = Math.max(1, Math.round((y + height) * h) - top))
  canvas.getContext('2d').drawImage(image, left, top, cw, ch, 0, 0, cw, ch)
  return canvas.toDataURL('image/jpeg', 0.93)
}

// Coordinates are always relative to the composited picture. The surrounding
// player can contain letterboxing, and has its own size and position.
export function frameRegion(bounds, start, end) {
  const { left, top, width, height } = bounds
  if (!(width > 0 && height > 0)) return
  const unit = (n) => Math.round(Math.min(1, Math.max(0, n)) * 1e6)
  const x1 = unit((start.clientX - left) / width)
  const y1 = unit((start.clientY - top) / height)
  const x2 = unit((end.clientX - left) / width)
  const y2 = unit((end.clientY - top) / height)
  const w = Math.abs(x1 - x2) / 1e6
  const h = Math.abs(y1 - y2) / 1e6
  if (w * width < 3 || h * height < 3) return
  return { x: Math.min(x1, x2) / 1e6, y: Math.min(y1, y2) / 1e6, width: w, height: h }
}

function paintRegion(box, region) {
  box.hidden = !region
  if (!region) return
  Object.assign(box.style, {
    left: region.x * 100 + '%',
    top: region.y * 100 + '%',
    width: region.width * 100 + '%',
    height: region.height * 100 + '%',
  })
}

export function bindFrameRegion(stage, { begin, submit, pick }) {
  const box = stage.ownerDocument.createElement('div')
  box.className = 'regionBox'
  box.hidden = true
  stage.append(box)
  let drag, selected, consumed
  function cancel() {
    if (!drag) return
    const { pointerId } = drag.start
    drag = undefined
    if (stage.hasPointerCapture(pointerId)) stage.releasePointerCapture(pointerId)
    stage.classList.remove('drawingRegion')
    paintRegion(box, selected)
  }
  stage.onpointerdown = (e) => {
    if (drag || !e.isPrimary || e.button !== 0) return
    // Editable captions have their own drag handle. Leave it in control.
    consumed = true
    if (e.target !== stage) return
    e.preventDefault()
    const context = begin()
    if (!context) return
    if (e.isTrusted) stage.setPointerCapture(e.pointerId)
    drag = { context, start: e, bounds: stage.getBoundingClientRect() }
    stage.classList.add('drawingRegion')
    paintRegion(box)
  }
  stage.onpointermove = (e) => {
    if (drag?.start.pointerId !== e.pointerId) return
    const region = frameRegion(drag.bounds, drag.start, e)
    if (region) drag.moved = true
    paintRegion(box, region)
  }
  stage.onpointerup = (e) => {
    if (drag?.start.pointerId !== e.pointerId) return
    const { bounds, start, context, moved } = drag
    const region = frameRegion(bounds, start, e)
    cancel()
    if (region || (!moved && Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) < 3))
      submit(context, region)
  }
  stage.onpointercancel = stage.onlostpointercapture = (e) => {
    if (drag?.start.pointerId === e.pointerId) cancel()
  }
  stage.onclick = (e) => {
    // A captured pointerup generates a click. Do not overwrite a region with
    // another reference to the whole frame.
    if (!consumed && e.target === stage) pick()
    consumed = false
  }
  return {
    cancel,
    get active() {
      return !!drag
    },
    show(region) {
      if (selected === region) return
      selected = region
      if (!drag) paintRegion(box, region)
    },
  }
}
