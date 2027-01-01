// At high zoom, labels land on exact picture frames. Coarser scales keep
// round wall-clock seconds even for fractional frame rates.
export function rulerMetrics(fps, unit) {
  const frames = [1, 2, 5, 10, 15, 20, 30, 60].find((n) => n < fps && n * unit >= 74)
  if (frames) return { step: frames, fine: true }
  const seconds =
    [1, 2, 5, 10, 20, 30, 60, 120, 300, 600, 1200, 1800, 3600, 7200].find((n) => n * fps * unit >= 56) ??
    14400
  return { step: seconds * fps, fine: false }
}

// The sticky lane headers do not scale. Measure the actual time grid on both
// sides of a redraw so rounding and the vertical scrollbar cannot move the pin.
export function timelineZoom({ timeline, scroll, slider, redraw, ready }) {
  const minus = timeline.querySelector('#zoomOut')
  const plus = timeline.querySelector('#zoomIn')
  const min = Number(slider.min)
  const max = Number(slider.max)
  let applied = Number(slider.value)
  let target = applied,
    pin,
    pending = false,
    gesture
  const touches = new Map()

  function controls() {
    minus.disabled = applied <= min
    plus.disabled = applied >= max
    slider.setAttribute('aria-valuetext', Math.round(applied * 100) + '%')
  }
  function anchor(clientX) {
    const lane = scroll.querySelector('.lane')
    if (!lane || !lane.offsetWidth) return
    const left = scroll.getBoundingClientRect().left + lane.offsetLeft
    const right = left + scroll.clientWidth - lane.offsetLeft
    const x = clientX ?? scroll.querySelector('#head')?.getBoundingClientRect().left
    const pixel = x >= left && x <= right ? x : (left + right) / 2
    const box = lane.getBoundingClientRect()
    // Integer scroll offsets can otherwise accumulate drift over a long pinch.
    if (pin && Math.abs(pixel - pin.pixel) < 1 && Math.abs(box.left + pin.fraction * box.width - pixel) < 1)
      return pin
    return { pixel, fraction: (pixel - box.left) / box.width }
  }
  function paint() {
    pending = false
    if (!ready()) {
      target = applied
      slider.value = String(applied)
      return
    }
    slider.value = target.toFixed(2)
    if (Number(slider.value) === applied) return
    applied = Number(slider.value)
    const top = scroll.scrollTop
    redraw()
    const lane = scroll.querySelector('.lane')?.getBoundingClientRect()
    if (lane && pin) scroll.scrollLeft += lane.left + pin.fraction * lane.width - pin.pixel
    if (scroll.scrollTop !== top) scroll.scrollTop = top
    controls()
  }
  function zoom(value, point) {
    if (!ready() || !Number.isFinite(value)) {
      slider.value = String(applied)
      return
    }
    target = Math.min(max, Math.max(min, value))
    pin = point ?? anchor()
    if (!pending) {
      pending = true
      requestAnimationFrame(paint)
    }
  }
  controls()
  slider.addEventListener('input', () => zoom(Number(slider.value)))
  minus.addEventListener('click', () => zoom(target / 1.4))
  plus.addEventListener('click', () => zoom(target * 1.4))

  // Chromium exposes trackpad pinch as a pixel wheel with ctrlKey. A regular
  // two-finger pan has no modifier and must reach the native scroll container.
  const active = { passive: false }
  scroll.addEventListener(
    'wheel',
    (e) => {
      if (!(e.ctrlKey || e.metaKey) || !e.deltaY || !ready()) return
      e.preventDefault()
      if (gesture || touches.size >= 2) return
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1
      const exponent = Math.max(-0.4, Math.min(0.4, (-e.deltaY * unit) / 100))
      zoom(target * Math.exp(exponent), anchor(e.clientX))
    },
    active
  )

  // WebKit reports the absolute scale since gesturestart, not per-event deltas.
  scroll.addEventListener(
    'gesturestart',
    (e) => {
      if (!ready() || touches.size >= 2) return
      e.preventDefault()
      gesture = { base: target, point: anchor(e.clientX) }
    },
    active
  )
  scroll.addEventListener(
    'gesturechange',
    (e) => {
      if (!gesture) return
      e.preventDefault()
      if (e.scale > 0) zoom(gesture.base * e.scale, gesture.point)
    },
    active
  )
  scroll.addEventListener(
    'gestureend',
    (e) => {
      if (gesture) e.preventDefault()
      gesture = null
    },
    active
  )

  // On touch screens one finger can already be trimming a clip when the
  // second finger lands. Cancel the draft before replacing the timeline DOM.
  const grid = scroll.querySelector('#grid')
  let pinch
  function fingers() {
    const [a, b] = touches.values()
    return {
      distance: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY),
      x: (a.clientX + b.clientX) / 2,
    }
  }
  grid.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType !== 'touch' || !e.target.closest('.lane') || touches.size >= 2) return
      touches.set(e.pointerId, e)
      if (touches.size !== 2) return
      grid.onpointercancel?.(e)
      if (!ready()) return
      const { distance, x } = fingers()
      if (distance < 1) return
      gesture = null
      pinch = { distance, base: target, point: anchor(x) }
      for (const id of touches.keys()) if (e.isTrusted) grid.setPointerCapture(id)
    },
    true
  )
  grid.addEventListener('pointermove', (e) => {
    if (!pinch || !touches.has(e.pointerId)) return
    touches.set(e.pointerId, e)
    const { distance, x } = fingers()
    if (distance > 0) zoom((pinch.base * distance) / pinch.distance, { ...pinch.point, pixel: x })
  })
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'])
    grid.addEventListener(event, (e) => {
      if (touches.delete(e.pointerId)) pinch = null
    })
}

// Move only the floating surfaces. Retain offsets from their respective
// edges while the preview resizes or a different inspector takes over.
export function floatPanels(main, moved) {
  const trim = main.querySelector('#sourceTrim')
  const transport = main.querySelector('.transport')
  const panels = main.querySelectorAll('aside')
  for (const panel of panels) {
    let dx = 0,
      dy = 0,
      drag
    const handle = (e) =>
      !e.target.closest('button, input, select, textarea') &&
      e.target.closest('.heading, .v2-title, #inspect > .row:first-child')
    const place = () => {
      if (panel.hidden || (!dx && !dy && !panel.style.translate)) return
      const edge = panel.offsetTop
      const width = main.clientWidth - 2 * edge - panel.offsetWidth
      const height =
        main.clientHeight - 2 * edge - transport.offsetHeight - trim.offsetHeight - panel.offsetHeight
      const sign = panel.id === 'libraryPanel' ? 1 : -1
      const x = sign * Math.max(0, Math.min(width, dx * sign))
      const y = Math.max(0, Math.min(height, dy))
      panel.style.translate = x || y ? x + 'px ' + y + 'px' : ''
      moved()
    }
    const resize = new ResizeObserver(place)
    for (const el of [main, panel, trim, transport]) resize.observe(el)
    panel.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary || e.button !== 0) return
      const grip = handle(e)
      for (const other of panels)
        other.classList.toggle('inFront', other === panel && !!(grip || panel.style.translate))
      if (!grip) return
      e.preventDefault()
      const rect = panel.getBoundingClientRect(),
        base = main.getBoundingClientRect()
      drag = {
        id: e.pointerId,
        x: e.clientX - (rect.left - base.left - panel.offsetLeft),
        y: e.clientY - (rect.top - base.top - panel.offsetTop),
      }
      grip.setPointerCapture(e.pointerId)
    })
    panel.addEventListener('pointermove', (e) => {
      if (drag?.id !== e.pointerId) return
      dx = e.clientX - drag.x
      dy = e.clientY - drag.y
      place()
    })
    panel.addEventListener('lostpointercapture', (e) => {
      if (e.pointerId === drag?.id) drag = null
    })
    panel.addEventListener('dblclick', (e) => {
      if (!handle(e)) return
      dx = dy = 0
      panel.classList.remove('inFront')
      place()
    })
  }
}

// Keep the workspace split proportional when the window itself resizes.
export function timelineHeight(handle, redraw) {
  const key = 'cocut.timelineHeight'
  const body = document.body
  const timeline = handle.parentElement
  const height = () => timeline.getBoundingClientRect().height
  let share, drag
  try {
    const saved = Number(localStorage.getItem(key))
    if (saved > 0 && saved < 1) share = saved
  } catch {}
  function bounds() {
    const usable = body.clientHeight - body.querySelector('header').offsetHeight
    const min = Math.max(80, Math.min(150, Math.floor(usable * 0.4)))
    return { min, max: Math.max(min, usable - Math.max(132, Math.round(usable * 0.21))) }
  }
  function display() {
    const { min, max } = bounds()
    timeline.classList.toggle('customSplit', share != null)
    if (share == null) body.style.removeProperty('--timeline-height')
    else {
      const size = Math.max(min, Math.min(max, Math.round(share * body.clientHeight)))
      body.style.setProperty('--timeline-height', size + 'px')
    }
    const actual = Math.round(height())
    handle.setAttribute('aria-valuemin', Math.min(min, actual))
    handle.setAttribute('aria-valuemax', Math.max(max, actual))
    handle.setAttribute('aria-valuenow', actual)
    handle.setAttribute('aria-valuetext', actual + ' 像素')
    redraw()
  }
  function remember() {
    try {
      if (share == null) localStorage.removeItem(key)
      else localStorage.setItem(key, String(share))
    } catch {}
  }
  function adjust(size) {
    const { min, max } = bounds()
    share = Math.max(min, Math.min(max, size)) / body.clientHeight
    display()
  }
  function reset() {
    share = undefined
    display()
    remember()
  }
  function finish(save) {
    if (!drag) return
    const { id, initial } = drag
    drag = undefined
    handle.classList.remove('resizing')
    if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id)
    if (save) remember()
    else {
      share = initial
      display()
    }
  }
  handle.onpointerdown = (e) => {
    if (drag || e.button !== 0 || !e.isPrimary) return
    drag = { id: e.pointerId, y: e.clientY, height: height(), initial: share }
    handle.setPointerCapture(e.pointerId)
    handle.classList.add('resizing')
  }
  handle.onpointermove = (e) => {
    if (drag?.id === e.pointerId) adjust(drag.height + drag.y - e.clientY)
  }
  handle.onpointerup = (e) => {
    if (e.pointerId === drag?.id) finish(true)
  }
  handle.onpointercancel = handle.onlostpointercapture = (e) => {
    if (e.pointerId === drag?.id) finish(false)
  }
  window.addEventListener('blur', () => finish(false))
  handle.ondblclick = reset
  handle.onkeydown = (e) => {
    const step = e.shiftKey ? 64 : 16
    const { min, max } = bounds()
    const sizes = { ArrowUp: height() + step, ArrowDown: height() - step, Home: min, End: max }
    if (!Object.hasOwn(sizes, e.key) && e.key !== 'Enter' && !(drag && e.key === 'Escape')) return
    e.preventDefault()
    e.stopPropagation()
    if (e.key === 'Escape') return finish(false)
    if (e.key === 'Enter') return reset()
    adjust(sizes[e.key])
    remember()
  }
  new ResizeObserver(display).observe(body)
  display()
}
