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
