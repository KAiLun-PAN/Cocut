import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { createCanvas } from '@napi-rs/canvas'
import { captionLayout } from '../../public/graphics.js'
import { editStageText } from '../web/core.js'

function monitor() {
  const changes = []
  const field = {
    isConnected: true,
    value: '雪线',
    maxLength: 72,
    dispatchEvent(event) {
      assert.equal(event.type, 'input')
      changes.push(this.value)
    },
  }
  const listeners = new Map()
  const doc = {
    addEventListener(name, fn) {
      listeners.set(name, fn)
    },
    removeEventListener(name) {
      listeners.delete(name)
    },
    createElement(tag) {
      if (tag === 'canvas') return createCanvas(640, 360)
      return {
        style: {},
        clientWidth: 120,
        scrollWidth: 120,
        classList: { add() {}, remove() {}, toggle() {} },
        setAttribute() {},
        append(child) {
          this.last = child
        },
        focus(opts) {
          assert.equal(opts.preventScroll, true)
        },
        select() {},
        remove() {
          this.removed = true
        },
        hasPointerCapture() {
          return false
        },
        setPointerCapture() {},
      }
    },
  }
  const stage = Object.assign(doc.createElement('div'), {
    ownerDocument: doc,
    clientHeight: 360,
    clientWidth: 640,
    querySelector() {
      return null
    },
    getBoundingClientRect() {
      return { width: 640, height: 360 }
    },
  })
  return { stage, doc, field, listeners, changes }
}
const bounds = { x: 0.5, y: 0.25, width: 0.33, size: 0.2, angle: 0.2 }
function press(input, key, other = {}) {
  input.onkeydown({ key, ...other, stopPropagation() {}, preventDefault() {} })
}
test('文字编辑不改坐标，中文选词时不提交，回车和失焦只提交一次', () => {
  const { stage, field, listeners, changes } = monitor()
  editStageText(stage, field, bounds, '主标题')
  const input = stage.last
  assert.equal(input.value, '雪线')
  assert.equal(input.style.left, '50%')
  assert.equal(input.style.top, '25%')
  assert.equal(input.style.transform, 'translate(-50%, -50%) rotate(0.2rad)')
  assert.equal(input.maxLength, field.maxLength)
  input.value = 'xue'
  press(input, 'Enter', { isComposing: true })
  press(input, 'Enter', { keyCode: 229 })
  assert.deepEqual(changes, [])
  input.value = '雪峰'
  press(input, 'Enter')
  input.onblur()
  assert.deepEqual(changes, ['雪峰'])
  assert.equal(listeners.size, 0)
  assert.equal(input.removed, true)
})
test('点外部确认，Esc、空白及过期的控件不写入工程', () => {
  const { stage, field, listeners, changes } = monitor()
  editStageText(stage, field, bounds, '副标题')
  stage.last.value = '山顶'
  listeners.get('pointerdown')({ target: stage })
  assert.deepEqual(changes, ['山顶'])
  for (const value of ['取消', '  ', '过期']) {
    editStageText(stage, field, bounds, '副标题')
    stage.last.value = value
    if (value === '过期') field.isConnected = false
    press(stage.last, value === '取消' ? 'Escape' : 'Enter')
    stage.last.onblur()
  }
  assert.deepEqual(changes, ['山顶'])
})
test('点字幕直接改字，轻微手抖不会触发吸附，真正拖拽可以取消', async () => {
  const { stage, doc, field, changes } = monitor()
  const source = (await readFile(new URL('../web/caption.js', import.meta.url), 'utf8'))
    .replace(/^import .*$/gm, '')
    .replace(/^export /gm, '')
  const captionPreview = runInNewContext(source + '\ncaptionPreview', {
    document: doc,
    editStageText,
    captionLayout,
  })
  const calls = []
  const preview = captionPreview({
    stage,
    field,
    p: { studio: true, width: 640, height: 360 },
    c: { at: 0, frames: 75, text: field.value, x: 0.499 },
    move: () => calls.push('move'),
    startDrag: () => calls.push('drag'),
    endDrag: (cancelled) => calls.push(cancelled),
  })
  preview.sync(12, false)
  const handle = stage.last.last
  const down = { button: 0, pointerId: 1, clientX: 320, clientY: 300, preventDefault() {} }
  handle.onpointerdown(down)
  handle.onpointermove({ ...down, clientX: 321 })
  handle.onpointerup({ ...down, type: 'pointerup' })
  assert.deepEqual(calls, [])
  stage.last.value = '山间'
  press(stage.last, 'Enter')
  assert.deepEqual(changes, ['山间'])
  handle.onpointerdown(down)
  handle.onpointermove({ ...down, clientX: 340 })
  press(handle, 'Escape')
  assert.deepEqual(calls, ['drag', 'move', true])
  handle.onpointerdown(down)
  handle.onpointermove({ ...down, clientX: 350 })
  handle.onpointerup({ ...down, type: 'pointerup' })
  assert.deepEqual(calls, ['drag', 'move', true, 'drag', 'move', false])
  assert.deepEqual(changes, ['山间'])
})
test('两字改长句时编辑框可加宽，字级和锚点保持稳定', () => {
  for (const size of [0.16, 0.087, 0.024]) {
    const { stage, field } = monitor()
    editStageText(stage, field, { ...bounds, size }, '画面文字')
    const input = stage.last
    const font = input.style.fontSize
    assert.equal(font, size * stage.clientHeight + 'px')
    input.value = '越过雪线'
    input.scrollWidth = 240
    input.oninput()
    assert.equal(input.style.width, '248px')
    assert.equal(input.style.left, '50%')
    assert.equal(input.style.fontSize, font)
    input.value = '雪线之上仍有星光'
    input.scrollWidth = 880
    input.oninput()
    assert.equal(input.style.width, '640px')
    assert.equal(input.style.fontSize, font)
  }
})
