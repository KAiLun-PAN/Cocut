import { maxImageEdge, maxImageLength } from './references.js'

// All rectangles use viewport CSS pixels until the final rasterization. Never
// request screen sharing or inspect a parent frame (including its composer).
export function rect(x, y, width, height) {
  return { left: x, top: y, right: x + width, bottom: y + height, width, height }
}
export function intersect(a, b) {
  if (!a || !b) return null
  const x = Math.max(a.left, b.left),
    y = Math.max(a.top, b.top)
  const w = Math.min(a.right, b.right) - x,
    h = Math.min(a.bottom, b.bottom) - y
  return w > 0 && h > 0 ? rect(x, y, w, h) : null
}
export function fit(box, w, h, mode = 'contain') {
  if (!w || !h || !box || mode === 'fill') return box
  const scale = (mode === 'cover' ? Math.max : Math.min)(box.width / w, box.height / h)
  return rect(
    box.left + (box.width - w * scale) / 2,
    box.top + (box.height - h * scale) / 2,
    w * scale,
    h * scale
  )
}
export function percentages(crop, area) {
  const pct = (v, n) => Math.max(0, Math.min(100, Math.round((v * 10000) / n) / 100))
  return {
    leftPct: pct(crop.left - area.left, area.width),
    topPct: pct(crop.top - area.top, area.height),
    rightPct: pct(crop.right - area.left, area.width),
    bottomPct: pct(crop.bottom - area.top, area.height),
  }
}
const $ = (id) => document.getElementById(id)
const bounds = (node) => node?.getBoundingClientRect()
const viewport = () => rect(0, 0, innerWidth, innerHeight)
export function mediaBox(node) {
  const box = bounds(node)
  if (!box?.width || !box.height) return null
  return fit(
    box,
    node.videoWidth || node.naturalWidth || node.width,
    node.videoHeight || node.naturalHeight || node.height,
    getComputedStyle(node).objectFit
  )
}
export function monitorBox(asset) {
  const main = asset ? $('assetBody').querySelector('video,img') : $('movie')
  const mix = $('mixScreen')
  const area = !asset && !mix.hidden ? bounds(mix) : mediaBox(main)
  return intersect(area, bounds(asset ? $('assetBody') : $('screen')))
}
function clip(c, r) {
  c.beginPath()
  c.rect(r.left, r.top, r.width, r.height)
  c.clip()
}
function picture(c, node, crop, required = false) {
  const box = mediaBox(node)
  const visible = intersect(crop, bounds(node))
  if (!visible || !intersect(box, visible)) return
  const s = getComputedStyle(node)
  if (s.visibility === 'hidden' || s.display === 'none' || +s.opacity === 0) return
  if (
    (node.tagName === 'VIDEO' && (node.readyState < 2 || node.seeking)) ||
    (node.tagName === 'IMG' && (!node.complete || !node.naturalWidth))
  ) {
    if (required) throw Error('正在定位这帧画面，稍后再框选')
    return
  }
  c.save()
  clip(c, visible)
  c.globalAlpha *= Number(s.opacity)
  c.drawImage(node, box.left, box.top, box.width, box.height)
  c.restore()
}
function paintFrame(c, part) {
  const { crop, area } = part
  if (area === 'asset') {
    picture(c, $('assetBody').querySelector('video,img'), crop, true)
    return
  }
  // The saved MP4 is already composited. A draft is still a source video
  // plus a stack of overlays, animated lettering and sometimes a DOM caption.
  picture(c, $('movie'), crop, true)
  const mix = $('mixScreen')
  if (!mix.hidden) {
    const layers = [...mix.querySelectorAll('video,img,canvas')].filter((node) => !node.hidden)
    const z = (node) => Number(getComputedStyle(node).zIndex) || 0
    for (const node of layers.sort((a, b) => z(a) - z(b))) picture(c, node, crop, true)
  }
  const caption = $('caption')
  if (caption.textContent && intersect(crop, bounds(caption))) {
    c.save()
    c.shadowColor = '#000'
    c.shadowBlur = 3
    c.shadowOffsetY = 1
    paintWords(c, caption.firstChild, getComputedStyle(caption), crop)
    c.restore()
  }
}

// Paint only visible controls in the requested region. Reuse the browser's
// laid-out text runs (including scrolled and wrapped lines), no HTML, hidden
// fields, URLs, attributes or neighboring window data are put in an attachment.
function font(c, s) {
  c.font = [s.fontStyle, s.fontWeight, s.fontSize, s.fontFamily].join(' ')
  c.textBaseline = 'middle'
  c.fillStyle = s.color
}
function paintWords(c, text, s, crop) {
  if (!text?.nodeValue?.trim()) return
  const range = document.createRange()
  range.selectNodeContents(text)
  if (!intersect(range.getBoundingClientRect(), crop)) return
  font(c, s)
  const draw = (value, r) => {
    if (!intersect(crop, r)) return
    const label = s.whiteSpace.startsWith('pre') ? value : value.replace(/\s+/g, ' ')
    c.fillText(label, r.left, r.top + r.height / 2 + 0.5)
  }
  const str = text.nodeValue
  const lines = range.getClientRects()
  if (lines.length === 1) return draw(str.trim(), lines[0])
  let index = 0,
    row,
    run = ''
  for (const ch of str) {
    range.setStart(text, index)
    index += ch.length
    range.setEnd(text, index)
    const r = range.getBoundingClientRect()
    if (!r.width) continue
    if (row && Math.abs(r.top - row.top) > 1) {
      draw(run, row)
      run = ''
      row = null
    }
    if (!row) row = rect(r.left, r.top, r.width, r.height)
    row.right = r.right
    run += ch
  }
  if (row) draw(run, row)
}
function paintField(c, node, s, r) {
  if (node.type === 'checkbox' || node.type === 'radio') {
    if (node.checked) {
      c.fillStyle = s.accentColor === 'auto' ? '#9dbff7' : s.accentColor
      c.fillRect(r.left + 2, r.top + 2, r.width - 4, r.height - 4)
    }
    return
  }
  if (node.type === 'range') {
    const ratio = (+node.value - Number(node.min || 0)) / (Number(node.max || 100) - Number(node.min || 0))
    c.fillStyle = '#73747a'
    c.fillRect(r.left, r.top + r.height / 2 - 1, r.width, 2)
    c.fillStyle = '#ddd'
    c.beginPath()
    c.arc(r.left + 6 + (r.width - 12) * ratio, r.top + r.height / 2, 5, 0, Math.PI * 2)
    c.fill()
    return
  }
  font(c, s)
  const label = node.selectedOptions?.[0]?.textContent || node.value || node.placeholder || ''
  const pad = parseFloat(s.paddingLeft) + 1
  if (node.tagName !== 'TEXTAREA') {
    c.fillText(label, r.left + pad - node.scrollLeft, r.top + r.height / 2)
    return
  }
  const step = parseFloat(s.lineHeight) || parseFloat(s.fontSize) * 1.2
  let line = '',
    y = r.top + parseFloat(s.paddingTop) + step / 2 - node.scrollTop
  for (const ch of label) {
    if (ch === '\n' || c.measureText(line + ch).width > r.width - 2 * pad) {
      c.fillText(line, r.left + pad, y)
      y += step
      line = ''
    }
    if (ch !== '\n') line += ch
  }
  c.fillText(line, r.left + pad, y)
}
function paintIcon(c, node, r, s) {
  const ref = node.querySelector('use')?.getAttribute('href')
  const shape = ref?.startsWith('#') ? $(ref.slice(1)) : node
  const view = shape?.viewBox?.baseVal
  if (!view?.width) return
  c.translate(r.left, r.top)
  c.scale(r.width / view.width, r.height / view.height)
  c.translate(-view.x, -view.y)
  c.lineWidth = parseFloat(s.strokeWidth) || 1.5
  c.strokeStyle = s.color
  c.fillStyle = s.color
  c.lineCap = 'round'
  c.lineJoin = 'round'
  for (const item of shape.querySelectorAll('path,rect,circle,use')) {
    const href = item.getAttribute('href')
    const el = item.tagName === 'use' && href?.startsWith('#') ? $(href.slice(1)) : item
    if (!el) continue
    const p = new Path2D(el.getAttribute('d') || '')
    if (el.tagName === 'circle')
      p.arc(el.cx.baseVal.value, el.cy.baseVal.value, el.r.baseVal.value, 0, Math.PI * 2)
    if (el.tagName === 'rect')
      p.roundRect(
        el.x.baseVal.value,
        el.y.baseVal.value,
        el.width.baseVal.value,
        el.height.baseVal.value,
        el.rx.baseVal.value
      )
    if (el.getAttribute('fill') === 'currentColor') {
      c.fill(p)
      if (item.hasAttribute('stroke')) {
        c.save()
        c.strokeStyle = item.getAttribute('stroke')
        c.lineWidth = Number(item.getAttribute('stroke-width')) || 1.5
        c.stroke(p)
        c.restore()
      }
    } else c.stroke(p)
  }
}
function paintPanel(c, root, crop) {
  function visit(node, limit) {
    if (
      node.matches(
        'script,style,dialog,[popover],#pointers,#toast,[data-marquee],input[type="file"],input[type="password"],[hidden]'
      )
    )
      return
    const s = getComputedStyle(node)
    if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return
    const box = bounds(node)
    const visible = intersect(box, limit)
    if (!visible && s.display !== 'contents') return
    c.save()
    c.globalAlpha *= Number(s.opacity)
    if (visible) {
      const radius = parseFloat(s.borderTopLeftRadius) || 0
      c.beginPath()
      c.roundRect(box.left, box.top, box.width, box.height, radius)
      c.fillStyle = s.backgroundColor
      c.fill()
      if (parseFloat(s.borderTopWidth)) {
        c.lineWidth = parseFloat(s.borderTopWidth)
        c.strokeStyle = s.borderTopColor
        c.stroke()
      }
      if (s.overflow !== 'visible' || node.matches('input,textarea,select')) {
        clip(c, visible)
        limit = visible
      }
    }
    if (node.matches('img,canvas,video')) picture(c, node, limit)
    else if (node.matches('svg')) paintIcon(c, node, box, s)
    else if (node.matches('input,textarea,select')) paintField(c, node, s, box)
    else {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) visit(child, limit)
        else if (child.nodeType === 3) paintWords(c, child, s, limit)
      }
    }
    c.restore()
  }
  visit(root, crop)
}
function encode(canvas) {
  let current = canvas
  for (let i = 0; i < 5; i++) {
    for (const quality of [0.92, 0.8, 0.68]) {
      const data = current.toDataURL('image/jpeg', quality).split(',')[1]
      if (data?.startsWith('/9j/') && data.length <= maxImageLength)
        return { data, width: current.width, height: current.height }
    }
    const small = document.createElement('canvas')
    small.width = Math.max(1, Math.round(current.width * 0.74))
    small.height = Math.max(1, Math.round(current.height * 0.74))
    small.getContext('2d').drawImage(current, 0, 0, small.width, small.height)
    current = small
  }
  throw Error('截图过大，请缩小框选范围')
}
export function capturePart(part, context) {
  const { area, at, basis = viewport() } = part
  const crop = intersect(intersect(part.crop, basis), viewport())
  if (!crop || crop.width < 2 || crop.height < 2) throw Error('请框选更大的区域')
  const canvas = document.createElement('canvas')
  const scale = Math.min(Math.max(2, devicePixelRatio), maxImageEdge / Math.max(crop.width, crop.height))
  canvas.width = Math.max(1, Math.round(crop.width * scale))
  canvas.height = Math.max(1, Math.round(crop.height * scale))
  const c = canvas.getContext('2d', { alpha: false })
  c.scale(canvas.width / crop.width, canvas.height / crop.height)
  c.translate(-crop.left, -crop.top)
  c.fillStyle = '#151518'
  c.fillRect(crop.left, crop.top, crop.width, crop.height)
  if (part.frame) paintFrame(c, part)
  else paintPanel(c, part.root || document.body, crop)
  const { data, width, height } = encode(canvas)
  const { id: project, version, revision } = context.state
  const ref = {
    project,
    version,
    revision,
    capture: crypto.randomUUID(),
    area,
    width,
    height,
    ...percentages(crop, basis),
  }
  if (at != null) ref.at = at
  if (context.dirty) ref.unsaved = true
  return { ref, data }
}
