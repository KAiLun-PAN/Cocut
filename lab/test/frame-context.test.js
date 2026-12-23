import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { setImmediate as flush } from 'node:timers/promises'
import { createCanvas, Image } from '@napi-rs/canvas'
import { createNative } from '../native.js'
import { selection, restoreSelection } from '../web/core.js'
import { references, annotationMetadata } from '../web/references.js'
import { cropFrame } from '../web/region.js'

const slot = 'openai/modelContext'
const project = {
  id: 'project',
  name: '口播',
  rate: '25/1',
  frames: 20,
  studio: true,
  revision: 7,
  version: 7,
  tracks: [
    { id: 'v1', name: '主视频' },
    { id: 'sub', name: '字幕' },
  ],
  assets: [
    { id: 'main', kind: 'video', file: '/private/movie.mp4', code: '/private/code.js', revision: 2 },
  ],
  clips: [
    { id: 'c1', track: 'v1', type: 'video', name: '镜头', asset: 'main', at: 0, from: 50, frames: 10 },
    {
      id: 's1',
      track: 'sub',
      type: 'caption',
      name: '字幕',
      text: '测试',
      at: 0,
      from: 0,
      frames: 10,
      metadata: { cue: 2, path: '/private/cues.json' },
    },
  ],
}
function pick(at) {
  return { ...selection(project, {}, at), selectionId: 'id-' + at, updated: Date.now() }
}

test('帧 0 单个标签保留时间码、字幕、各轨源点，舍弃媒体地址和本地元数据', () => {
  const s = pick(0)
  const blocks = references(s)
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0]._meta['openai/title'], '单帧 · 00:00.000')
  assert.doesNotMatch(JSON.stringify(blocks), /private|sourceFile|base64/)
  const { selectionId, cocut: r } = JSON.parse(blocks[0].text)
  assert.equal(selectionId, s.selectionId)
  assert.deepEqual(
    [r.type, r.at, r.endExclusive, r.time, r.project, r.revision, r.version, r.fps],
    ['frame', 0, 1, '00:00.000', 'project', 7, 7, 25]
  )
  assert.deepEqual(
    r.items.map((i) => [i.clip, i.from, i.sourceEndExclusive]),
    [
      ['c1', 50, 51],
      ['s1', 50, 51],
    ]
  )
  assert.equal(r.items[1].text, '测试')
  assert.equal(r.items[1].sources[0].source.start, 50)
  assert.throws(() => references({ ...s, frame: pick(1).frame }), /过期/)
  assert.equal(restoreSelection(project, { ...s, updated: Date.now() - 900001 }), undefined)
  assert.equal(restoreSelection({ ...project, version: 8 }, s), undefined)
})

test('无片段的空帧仍有一个可恢复的单帧引用，和清空选区分开', () => {
  const empty = pick(19)
  assert.deepEqual(empty.items, [])
  assert.equal(restoreSelection(project, empty), empty)
  assert.equal(references(empty).length, 1)
  assert.equal(annotationMetadata(empty).time, empty.frame.time)
  assert.equal(annotationMetadata(empty).frames, '[19,20) @ 25/1')
  assert.deepEqual(references({ items: [] }), [])
})

async function host({ initial, rejectImage, caps = { experimental: { [slot]: {} } } } = {}) {
  const sent = [],
    restored = [],
    removed = [],
    status = [],
    paths = []
  let receive
  function dispatch(data) {
    receive({ source: parent, origin: 'https://host.test', data: { jsonrpc: '2.0', ...data } })
  }
  const parent = {
    postMessage({ id, method, params }) {
      if (!id) return
      let result, error
      if (method === 'ui/initialize') result = { hostCapabilities: caps, hostContext: { [slot]: initial } }
      else if (method === 'resources/read') {
        paths.push(params.uri)
        const value = params.uri.endsWith('binding')
          ? true
          : params.uri.endsWith('state')
            ? { stamp: 'v7' }
            : { src: 'still' }
        result = { contents: [{ text: JSON.stringify(value) }] }
      } else if (method === 'ui/update-model-context') {
        sent.push(structuredClone(params.content))
        if (rejectImage && params.content.some((b) => b.type === 'image'))
          error = { message: 'unsupported image' }
        result = { _meta: { [slot]: { updateId: 'ack-' + sent.length } } }
      }
      queueMicrotask(() => dispatch({ id, result, error }))
    },
  }
  const app = runInNewContext('(' + createNative.toString() + ')(references)', {
    window: { parent, addEventListener: (_, f) => (receive = f) },
    references,
    Image,
    document: { createElement: () => createCanvas(1, 1), getElementById: () => ({}) },
    setTimeout: () => 0,
    clearTimeout() {},
  })
  const panel = app.connectPanel({
    onRestore: (d) => restored.push(structuredClone(d)),
    onRemove: (id, clips) => removed.push([id, ...clips]),
    onStatus: (s) => status.push(s),
  })
  await app.start(() => app.api('state'))
  const changed = async (content, updateId) => {
    dispatch({ method: 'ui/notifications/host-context-changed', params: { [slot]: { content, updateId } } })
    await flush()
  }
  return { sent, status, removed, restored, paths, app, panel, changed }
}

test('原生帧引用传缩略图和模型专用成片图，恢复、移除和回声按同一选区处理', async () => {
  const h = await host()
  await h.app.api('still', { frame: 0 })
  assert.equal(h.paths.at(-1), 'cocut-lab://editor/studio/still/v7/0')
  const src = createCanvas(960, 540).toDataURL('image/jpeg', 0.9)
  const s = pick(0)
  h.panel.send(s, src)
  for (let i = 0; !h.sent.length && i < 100; i++) await new Promise((resolve) => setTimeout(resolve, 5))
  const [chip, photo] = h.sent[0]
  assert.ok(chip._meta['openai/thumbnail'].src.length < Math.min(src.length, 5001))
  assert.equal(chip.text, references(s)[0].text)
  assert.equal(photo.type, 'image')
  assert.equal(photo.data, src.split(',')[1])
  assert.deepEqual(photo.annotations.audience, ['assistant'])
  assert.equal(h.status.at(-1), 'accepted')
  const restored = await host({ initial: { content: [chip, photo] } })
  assert.equal(restored.restored[0].refs[0].type, 'frame')
  assert.equal(restored.restored[0].selectionId, s.selectionId)
  await h.changed([], 'ack-1')
  await h.changed([chip], 'image-removed')
  await h.changed([{ ...photo, _meta: { 'cocut/selectionId': 'old' } }], 'stale-image')
  assert.equal(h.removed.length, 0)
  await h.changed([photo], 'chip-removed')
  assert.deepEqual(h.removed, [[s.selectionId]])
})

test('宿主拒图时保留原有文字坐标，不向宿主传本地 URL，连续选帧仅发最新一帧', async () => {
  const h = await host({ rejectImage: true })
  const s = pick(19)
  h.panel.send(pick(0), 'data:image/jpeg;base64,/9j/AA==')
  h.panel.send(s, 'data:image/jpeg;base64,/9j/AA==')
  await flush()
  assert.equal(h.sent.length, 2)
  assert.deepEqual(h.sent[1], references(s))
  assert.equal(h.status.at(-1), 'accepted')
  await h.changed([], 'dismiss')
  assert.deepEqual(h.removed, [[s.selectionId]])
  h.panel.send(pick(2), 'file:///private/movie.jpg')
  await flush()
  assert.deepEqual(h.sent.at(-1), references(pick(2)))
  const text = await host({ caps: { updateModelContext: { text: {} } } })
  text.panel.send(s, 'data:image/jpeg;base64,/9j/AA==')
  await flush()
  assert.equal(text.sent[0].length, 1)
  assert.equal(text.sent[0][0].text, references(s)[0].text)
})

test('画面框选仅引用一张局部图，输入框可恢复同一帧的坐标', async () => {
  const s = pick(4)
  const region = { x: 0.25, y: 0.3, width: 0.5, height: 0.5 }
  s.frame = selection(project, {}, 4, region).frame
  const src = cropFrame(createCanvas(1, 1), createCanvas(640, 360), region)
  const h = await host()
  h.panel.send(s, src)
  await flush()
  const [chip, image] = h.sent[0]
  const ref = JSON.parse(chip.text).cocut
  assert.equal(chip._meta['openai/title'], '画面区域 · 00:00.160')
  assert.ok(chip._meta['openai/thumbnail'].src)
  assert.deepEqual(ref.region, s.frame.region)
  assert.deepEqual(JSON.parse(annotationMetadata(s).region), s.frame.region)
  assert.equal(image.data, src.split(',')[1])
  assert.deepEqual(image.annotations.audience, ['assistant'])
  const reopened = await host({ initial: { content: [chip, image] } })
  assert.deepEqual(reopened.restored[0].refs[0].region, s.frame.region)
})
