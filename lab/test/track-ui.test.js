import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { timelineHeight } from '../web/zoom.js'
import { change } from '../web/core.js'
import { visible } from '../web/paint.js'
import { titleState } from '../../public/graphics.js'
import { encode } from '../../lib/media.js'
import { render } from '../render.js'

test('面板高度可以拖动、取消、随窗口缩放，双击或回车恢复默认', () => {
  let px, saved, observe
  const classes = { toggle() {}, add() {}, remove() {} }
  const body = {
    clientHeight: 1000,
    querySelector: () => ({ offsetHeight: 50 }),
    style: {
      setProperty: (_, value) => {
        px = parseFloat(value)
      },
      removeProperty: () => {
        px = undefined
      },
    },
  }
  const handle = {
    parentElement: { classList: classes, getBoundingClientRect: () => ({ height: px ?? 320 }) },
    setAttribute(k, v) {
      this[k] = v
    },
    classList: classes,
    setPointerCapture() {},
    hasPointerCapture() {
      return false
    },
  }
  const install = runInNewContext('(' + timelineHeight.toString() + ')', {
    document: { body },
    window: { addEventListener() {} },
    ResizeObserver: class {
      constructor(fn) {
        observe = fn
      }
      observe() {}
    },
    localStorage: {
      getItem: () => saved,
      setItem: (_, v) => {
        saved = v
      },
      removeItem: () => {
        saved = null
      },
    },
  })
  const pointer = { pointerId: 1, button: 0, isPrimary: true, clientY: 600 }
  const key = (key) => handle.onkeydown({ key, preventDefault() {}, stopPropagation() {} })
  install(handle, () => {})
  handle.onpointerdown(pointer)
  handle.onpointermove({ ...pointer, clientY: 420 })
  assert.equal(px, 500)
  handle.onpointerup(pointer)
  assert.equal(saved, '0.5')
  handle.onpointerdown(pointer)
  handle.onpointermove({ ...pointer, clientY: -300 })
  assert.equal(px, handle['aria-valuemax'])
  handle.onpointercancel(pointer)
  assert.equal(px, 500)
  body.clientHeight = 800
  observe()
  assert.equal(px, 400)
  key('ArrowUp')
  assert.equal(px, 416)
  handle.ondblclick()
  assert.equal(saved, null)
  assert.equal(px, undefined)
  key('Home')
  assert.equal(px, handle['aria-valuemin'])
  key('Enter')
  assert.equal(px, undefined)
})

test('主视频下的同文图文不应让上方的字幕消失', () => {
  const content = { text: 'Hello', start: 0, end: 1 }
  const plan = {
    captions: [content],
    storyboard: { style: 'studio', scenes: [{ ...content, title: 'Hello', lines: [], kind: 'question' }] },
  }
  assert.ok(titleState(plan, 0.5).scene)
  assert.deepEqual(titleState({ ...plan, trackOrder: ['sub', 'v1', 'title'] }, 0.5), {
    scene: null,
    cue: content,
  })
})

test('Lab 保留片段和源时间，拒绝残缺或重复的排序', () => {
  const p = {
    revision: 1,
    frames: 30,
    tracks: [{ id: 'sub' }, { id: 'v1' }],
    clips: [
      { id: 'a', at: 0, frames: 20, from: 0, track: 'sub' },
      { id: 'b', at: 0, frames: 10, from: 40, track: 'v1' },
    ],
  }
  const move = (order) => change(p, [{ action: 'reorder', order }])
  const after = move(['v1', 'sub'])
  assert.deepEqual(
    visible(p).map((c) => c.id),
    ['b', 'a']
  )
  assert.deepEqual(
    visible(after).map((c) => c.id),
    ['a', 'b']
  )
  assert.deepEqual(after.clips, p.clips)
  assert.equal(after.revision, 2)
  for (const bad of [['sub'], ['sub', 'sub'], ['sub', 'other']]) assert.throws(() => move(bad))
})

test('Lab MP4 在两个文字轨中间叠放视频，只遮挡下层文字', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'cocut-layer-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const width = 320,
    height = 180,
    frames = 8,
    rate = '25/1'
  await mkdir(join(root, 'media'))
  await encode([
    '-f',
    'lavfi',
    '-i',
    'color=c=blue:s=320x180:r=25',
    '-frames:v',
    frames,
    '-pix_fmt',
    'yuv420p',
    join(root, 'media', 'test.mp4'),
  ])
  const text = { at: 0, from: 0, frames, text: 'TITLE', type: 'title' }
  const p = {
    width,
    height,
    frames,
    rate,
    revision: 1,
    tracks: [{ id: 'label' }, { id: 'pic' }, { id: 'caption' }],
    assets: [{ id: 'v1', file: 'test.mp4', kind: 'video', frames }],
    clips: [
      { ...text, id: 'l', track: 'label', y: 0.25 },
      { at: 0, from: 0, frames, id: 'v', track: 'pic', asset: 'v1', type: 'video' },
      { ...text, id: 'c', track: 'caption', y: 0.75 },
    ],
  }
  async function whitePixels(scene) {
    const dest = join(root, scene.revision + '.mp4')
    await render(scene, root, dest)
    const chunks = []
    await encode(['-i', dest, '-frames:v', 1, '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1'], {
      data: (b) => chunks.push(b),
    })
    const pixels = Buffer.concat(chunks)
    assert.equal(pixels.length, width * height)
    const mid = (width * height) / 2
    return [pixels.subarray(0, mid), pixels.subarray(mid)].map((half) => half.some((v) => v > 210))
  }
  assert.deepEqual(await whitePixels(p), [true, false])
  const next = change(p, [{ action: 'reorder', order: ['caption', 'pic', 'label'] }])
  assert.deepEqual(await whitePixels(next), [false, true])
})
