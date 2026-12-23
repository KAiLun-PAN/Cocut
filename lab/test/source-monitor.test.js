import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { fps, time } from '../web/core.js'

// Use the plugin's source monitor with a controlled media clock and real DOM
// event semantics for metadata, play and pause.
const code = (await readFile(new URL('../web/player.js', import.meta.url), 'utf8')).split(
  'export function sourceMonitor'
)[1]
const html = await readFile(new URL('../web/index.html', import.meta.url), 'utf8')
class Part extends EventTarget {
  constructor(name) {
    super()
    this.name = name
    this.dataset = {}
    this.attributes = {}
    this.style = { setProperty: (key, v) => (this.style[key] = v) }
    this.classList = { toggle: (k, v) => (this[k] = v) }
    this.children = []
    this.paused = true
    this.currentTime = 0
  }
  setAttribute(k, v) {
    this.attributes[k] = v
  }
  getAttribute(k) {
    return this.attributes[k]
  }
  removeAttribute(k) {
    delete this.attributes[k]
  }
  querySelector(selector) {
    return selector === '.cover' ? this : null
  }
  replaceChildren() {
    this.children = []
  }
  getBoundingClientRect() {
    return { width: 200 }
  }
  focus() {}
  setPointerCapture() {}
  async play() {
    this.paused = false
    this.dispatchEvent(new Event('play'))
  }
  pause() {
    if (this.paused) return
    this.paused = true
    this.dispatchEvent(new Event('pause'))
  }
}
function harness(kind = 'video', frames = 100, rate = '25/1') {
  const elements = Object.fromEntries(
    [...html.matchAll(/id="([^"]+)"/g)].map((m) => [m[1], new Part(m[1])])
  )
  const $ = (id) => elements[id]
  const make = (parent, tag, cls) => {
    const part = new Part(cls || tag)
    parent.children.push(part)
    return part
  }
  let down,
    restores = 0
  const create = runInNewContext('(function sourceMonitor' + code + ')', {
    fps,
    time,
    AbortController,
    document: { addEventListener: (name, listener) => (down = listener) },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
  })
  const monitor = create({
    $,
    make,
    setMedia() {},
    waveform() {},
    icon() {},
    toast: assert.fail,
    restore() {
      restores++
    },
  })
  const open = (id, kind, frames) => {
    monitor.open({ id, kind, name: '素材', file: id, frames }, new Part('card'), rate, false)
    const node = $('sourceMedia').children[0]
    if (kind !== 'image') {
      node.duration = (frames || 100) / fps(rate)
      node.dispatchEvent(new Event('loadedmetadata'))
    }
    return node
  }
  const node = open('a', kind, frames)
  const get = () => {
    const r = monitor.range('a')
    return r ? [r.from, r.frames] : null
  }
  return { monitor, node, $, get, open, restoreCount: () => restores, down }
}
test('素材入出点包含当前帧，支持清除单端、整段和重画反向边界', () => {
  const { monitor, node, get, $ } = harness()
  assert.equal(get(), null)
  node.currentTime = 0.4
  monitor.mark('in')
  assert.deepEqual(get(), [10, 90])
  node.currentTime = 1.2
  monitor.mark('out')
  assert.deepEqual(get(), [10, 21])
  assert.equal($('sourceDuration').textContent, '00:00.840')
  assert.equal(monitor.range('other'), null)
  monitor.mark('clearIn')
  assert.deepEqual(get(), [0, 31])
  node.currentTime = 2
  $('sourceMarkIn').onclick({})
  assert.deepEqual(get(), [50, 50])
  node.currentTime = 1
  $('sourceMarkOut').onclick({})
  assert.deepEqual(get(), [0, 26])
  monitor.mark('clearOut')
  assert.equal(get(), null)
  node.currentTime = 4
  monitor.mark('in')
  monitor.mark('out')
  assert.deepEqual(get(), [99, 1])
  $('sourceClear').onclick()
  assert.equal(get(), null)
})
test('拖动两端手柄精确定位，最短一帧，手柄不会被视为可拖素材', () => {
  const { monitor, node, $, get } = harness('audio')
  const drag = (name, dx) => {
    const el = $(name)
    assert.equal(el.dataset.sourceDrag, undefined)
    el.onpointerdown({
      isPrimary: true,
      button: 0,
      clientX: 50,
      pointerId: 1,
      preventDefault() {},
      stopPropagation() {},
    })
    el.onpointermove({ pointerId: 1, clientX: 50 + dx })
    el.onpointerup({ pointerId: 1 })
  }
  monitor.toggle()
  assert.equal(node.paused, false)
  drag('sourceIn', 40)
  assert.equal(node.paused, true)
  assert.equal(node.currentTime, 0.8)
  drag('sourceOut', -40)
  assert.deepEqual(get(), [20, 60])
  assert.equal(node.currentTime, 79 / 25)
  drag('sourceIn', 200)
  assert.deepEqual(get(), [79, 1])
  monitor.mark('clear')
  assert.equal($('sourceRange').dataset.sourceDrag, 'a')
  assert.equal($('sourceMedia').children[1].dataset.sourceDrag, 'a')
  assert.equal($('sourceSeek').dataset.sourceDrag, undefined)
})
test('选段和进度控件不关闭预览，点空白恢复，切换不同素材不继承上段', () => {
  const { monitor, node, open, $, down, restoreCount } = harness()
  assert.equal(node.dataset.sourceDrag, 'a')
  $('sourceSeek').valueAsNumber = 2
  $('sourceSeek').oninput()
  assert.equal(node.currentTime, 2)
  monitor.mark('out')
  down({ button: 0, target: { closest: (s) => s.includes('#sourceTrim') } })
  assert.ok(monitor.active)
  down({ button: 0, target: { closest: (s) => s.includes('#timelineResize') } })
  assert.ok(monitor.active)
  const image = open('image', 'image')
  assert.equal(monitor.range('a'), null)
  assert.equal(image.dataset.sourceDrag, 'image')
  assert.equal($('sourceTrim').hidden, true)
  assert.equal(restoreCount(), 0)
  down({ button: 0, target: { closest: () => false } })
  assert.equal(monitor.active, false)
  assert.equal(restoreCount(), 1)
  monitor.pause()
})
test('分数帧率下标记出点仍包含按微秒截断的最后一帧', () => {
  const { monitor, node, get } = harness('video', 300, '30000/1001')
  node.currentTime = 0.033366
  monitor.mark('in')
  node.currentTime = 0.066733
  monitor.mark('out')
  assert.deepEqual(get(), [1, 2])
})
test('标好两端后可从入点回看，清除标记恢复完整预览', () => {
  const { monitor, node, $ } = harness()
  node.currentTime = 0.32
  monitor.mark('in')
  monitor.toggle()
  node.currentTime = 0.96
  monitor.mark('out')
  assert.equal(node.paused, true)
  monitor.toggle()
  assert.equal(node.currentTime, 0.32)
  assert.equal($('sourceDuration').dataset.sourceDrag, 'a')
  monitor.pause()
  monitor.mark('clear')
  node.currentTime = 1.28
  monitor.toggle()
  assert.equal(node.currentTime, 1.28)
})
