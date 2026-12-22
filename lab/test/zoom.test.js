import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { timelineZoom, rulerMetrics } from '../web/zoom.js'

// Realistic geometry with a 120 px sticky header inside a scrolled viewport
// 50 px from the window's left edge. Redraw replaces the lane and the head.
function fixture(initial = 1, round = false) {
  const frames = []
  const install = runInNewContext('(' + timelineZoom.toString() + ')', {
    requestAnimationFrame: (fn) => frames.push(fn),
  })
  const targets = {}
  function element(selector) {
    const listeners = {}
    return (targets[selector] = {
      querySelector: (s) => targets[s],
      addEventListener: (name, listener) => (listeners[name] = listener),
      setAttribute(name, value) {
        this[name] = value
      },
      fire(name, props = {}) {
        const e = {
          ...props,
          target: { closest: () => targets['.lane'] },
          preventDefault() {
            this.handled = true
          },
        }
        listeners[name](e)
        return !!e.handled
      },
    })
  }
  const timeline = element('.timeline'),
    scroll = element('#scroll'),
    grid = element('#grid')
  const plus = element('#zoomIn'),
    minus = element('#zoomOut')
  const slider = Object.assign(element('#zoom'), { min: '1', max: '32', value: String(initial) })
  const state = { ready: true, draws: 0, head: 0.4 }
  const point = (x) => (scroll.scrollLeft + x - 170) / state.width
  const at = (fraction) => fraction * state.width + 170 - scroll.scrollLeft
  let position = 0
  Object.assign(scroll, { clientWidth: 920, scrollTop: 86, getBoundingClientRect: () => ({ left: 50 }) })
  Object.defineProperty(scroll, 'scrollLeft', {
    get: () => position,
    set: (value) => {
      position = Math.max(0, Math.min(state.width - 800, round ? Math.round(value) : value))
    },
  })
  function redraw() {
    state.width = 800 * Number(slider.value)
    scroll.scrollLeft = 0
    scroll.scrollTop = 0
    targets['.lane'] = {
      offsetLeft: 120,
      offsetWidth: state.width,
      getBoundingClientRect: () => ({ left: at(0), width: state.width }),
    }
    targets['#head'] = { getBoundingClientRect: () => ({ left: at(state.head) }) }
    state.draws++
  }
  redraw()
  scroll.scrollTop = 86
  state.draws = 0
  install({ timeline, scroll, slider, redraw, ready: () => state.ready })
  function flush() {
    assert.ok(frames.length <= 1)
    frames.shift()?.()
  }
  return { scroll, slider, grid, plus, minus, flush, point, at, state }
}
function near(expected, actual) {
  assert.ok(Math.abs(expected - actual) < 0.000001, expected + ' != ' + actual)
}
test('双指捏合、Ctrl 与 Cmd 滚轮按帧合并，光标下的时间不变，普通滚动透传', () => {
  const { scroll, slider, flush, point, state } = fixture(2)
  scroll.scrollLeft = 322
  const x = 603
  const ref = point(x)
  const wheel = (data) => scroll.fire('wheel', { clientX: x, deltaY: -12, ...data })
  assert.equal(wheel({}), false)
  assert.equal(wheel({ ctrlKey: true, deltaY: 0, deltaX: 30 }), false)
  assert.ok(wheel({ ctrlKey: true }))
  assert.ok(wheel({ metaKey: true }))
  assert.equal(state.draws, 0)
  flush()
  assert.equal(state.draws, 1)
  assert.equal(scroll.scrollTop, 86)
  near(point(x), ref)
  assert.ok(Number(slider.value) > 2)
  for (let i = 0; i < 12; i++) wheel({ deltaY: -8, ctrlKey: true, deltaMode: 1 })
  flush()
  assert.equal(Number(slider.value), 32)
  near(point(x), ref)
  for (let i = 0; i < 12; i++) wheel({ deltaY: 4, metaKey: true, deltaMode: 2 })
  flush()
  assert.equal(Number(slider.value), 1)
  assert.equal(scroll.scrollLeft, 0)
})
test('WebKit 手势采用绝对倍率，滑杆和加减键以播放头为中心', () => {
  const { scroll, slider, flush, at, state, minus, plus } = fixture()
  const x = at(state.head)
  assert.equal(minus.disabled, true)
  scroll.fire('gesturestart', { clientX: x })
  for (const scale of [1.5, 2, 2.6]) {
    assert.ok(scroll.fire('gesturechange', { scale }))
    flush()
    near(at(state.head), x)
    assert.equal(Number(slider.value), scale)
  }
  scroll.fire('gestureend')
  minus.fire('click')
  flush()
  near(at(state.head), x)
  plus.fire('click')
  flush()
  near(at(state.head), x)
  slider.value = '32'
  slider.fire('input')
  flush()
  assert.ok(plus.disabled)
  near(at(state.head), x)
  assert.equal(slider['aria-valuetext'], '3200%')
})
test('触屏第二指按下撤销片段拖动，缩放结束不残留拖动', () => {
  const { grid, slider, flush, point, state } = fixture()
  const finger = (event, pointerId, clientX) =>
    grid.fire(event, { pointerId, clientX, clientY: 100, pointerType: 'touch' })
  const original = point(500)
  finger('pointerdown', 1, 460)
  state.ready = false
  grid.onpointercancel = () => (state.ready = true)
  finger('pointerdown', 2, 540)
  finger('pointermove', 2, 620)
  flush()
  assert.equal(Number(slider.value), 2)
  near(point(540), original)
  finger('pointerup', 1, 460)
  finger('pointermove', 2, 690)
  flush()
  assert.equal(state.draws, 1)
  finger('pointerup', 2, 690)
})
test('拖剪期间不重绘，切换工程时丢弃尚未显示的缩放', () => {
  const { scroll, slider, flush, state } = fixture(3)
  const wheel = () => scroll.fire('wheel', { clientX: 300, ctrlKey: true, deltaY: -27 })
  assert.ok(wheel())
  state.ready = false
  flush()
  assert.equal(wheel(), false)
  assert.equal(state.draws, 0)
  assert.equal(Number(slider.value), 3)
})
test('持续捏合几十次，整数像素滚动也不积累偏差', () => {
  const { scroll, point, at, flush, slider } = fixture(1, true)
  const x = 481.75,
    initial = point(x)
  for (let i = 0; i < 160; i++) {
    scroll.fire('wheel', { clientX: x, ctrlKey: true, deltaY: -2.12 })
    flush()
    assert.ok(Math.abs(at(initial) - x) <= 0.51)
  }
  assert.ok(Number(slider.value) > 28)
})
test('精细刻度对齐帧，粗刻度对齐整秒，短片和长片标签均保留间距', () => {
  for (const rate of [24, 25, 30, 30000 / 1001, 60]) {
    for (const unit of [0.01, 0.05, 2, 5.2, 11, 17, 88]) {
      const { step, fine } = rulerMetrics(rate, unit)
      assert.ok(step * unit >= (fine ? 74 : 56))
      if (fine) assert.ok(Number.isInteger(step) && step < rate)
      else near(step / rate, Math.round(step / rate))
    }
  }
  assert.deepEqual(rulerMetrics(25, 100), { step: 1, fine: true })
})
