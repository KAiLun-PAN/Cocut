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

async function host({
  initial,
  rejectImage,
  caps = { experimental: { [slot]: {} } },
  context = {},
  refuse,
  navigator,
  noResources,
  refuseCalls,
  name = 'Host',
  height = 800,
  location,
} = {}) {
  const sent = [],
    posted = [],
    traced = [],
    restored = [],
    removed = [],
    status = [],
    paths = [],
    calls = []
  const styles = {}
  const scroll = { scrollTop: 0, addEventListener: (name, fn) => (scroll[name] = fn) }
  let receive
  function dispatch(data) {
    receive({ source: parent, origin: 'https://host.test', data: { jsonrpc: '2.0', ...data } })
  }
  const parent = {
    postMessage({ id, method, params }, options) {
      posted.push({ method, params, options })
      if (!id) return
      let result, error
      if (method === 'ui/initialize')
        result = {
          hostInfo: { name, version: '1' },
          hostCapabilities: caps,
          hostContext: { [slot]: initial, ...context },
        }
      const data = (path) =>
        JSON.stringify(
          path.endsWith('binding') ? true : path.endsWith('state') ? { stamp: 'v7' } : { src: 'still' }
        )
      if (method === 'tools/call' && refuseCalls)
        result = {
          isError: true,
          content: [{ type: 'text', text: 'The tool did not run: ' + refuseCalls }],
        }
      else if (method === 'tools/call' && params.arguments.route === 'read') {
        const asked = params.arguments.body.paths
        calls.push(asked.length)
        paths.push(...asked.map((path) => 'tool:' + path))
        result = {
          content: [{ type: 'text', text: JSON.stringify(asked.map((path) => ({ text: data(path) }))) }],
        }
      } else if (method === 'tools/call') {
        traced.push(params.arguments)
        result = { content: [{ type: 'text', text: '{}' }] }
      } else if (method === 'resources/read' && noResources) {
        paths.push(params.uri)
        error = { code: -32050, message: 'Resource unavailable: read_failed' }
      } else if (method === 'resources/read') {
        paths.push(params.uri)
        result = { contents: [{ text: data(params.uri) }] }
      } else if (method === 'ui/update-model-context') {
        sent.push(structuredClone(params.content))
        if (refuse?.()) error = { message: 'Refused: send this update only from a click' }
        if (rejectImage && params.content.some((b) => b.type === 'image'))
          error = { message: 'unsupported image' }
        result = { _meta: { [slot]: { updateId: 'ack-' + sent.length } } }
      }
      queueMicrotask(() => dispatch({ id, result, error }))
    },
  }
  const app = runInNewContext('(' + createNative.toString() + ')(references)', {
    window: {
      parent,
      innerWidth: 1200,
      innerHeight: height,
      location,
      addEventListener: (name, f) => {
        if (name === 'message') receive = f
      },
    },
    references,
    URL,
    ...(navigator ? { navigator } : {}),
    Image,
    document: {
      createElement: () => createCanvas(1, 1),
      getElementById: (id) => (id === 'scroll' ? scroll : {}),
      documentElement: { style: { setProperty: (key, value) => (styles[key] = value) } },
    },
    setTimeout: () => 0,
    clearTimeout() {},
  })
  const panel = app.connectPanel({
    onRestore: (d) => restored.push(structuredClone(d)),
    onRemove: (id, clips) => removed.push([id, ...clips]),
    onStatus: (s) => status.push(s),
    describe: (s) => '【CoCut 引用】' + s.items.length + ' 项\ncocut_lab_selection ' + s.selectionId,
  })
  await app.start(() => app.api('state'))
  const changed = async (content, updateId) => {
    dispatch({ method: 'ui/notifications/host-context-changed', params: { [slot]: { content, updateId } } })
    await flush()
  }
  const cover = (rects) =>
    dispatch({
      method: 'ui/notifications/host-context-changed',
      params: { 'openai/occludingRects': rects },
    })
  return {
    dispatch,
    sent,
    posted,
    traced,
    status,
    removed,
    restored,
    paths,
    calls,
    app,
    panel,
    changed,
    cover,
    styles,
    scroll,
  }
}

test('输入框只延长时间线滚动范围，编辑底轨时保留滚动位置', async () => {
  const { cover, styles, app, scroll } = await host()
  cover([
    { x: 350, y: 620, width: 500, height: 165 },
    { x: 0, y: 0, width: 1200, height: 40 },
  ])
  assert.equal(app.clearance(50, 51), 0)
  assert.equal(app.clearance(400, 420), 188)
  assert.deepEqual(styles, { '--composer-gap': '188px', '--scroll-tail': '188px' })
  scroll.scrollTop = 84
  cover([{ x: 350, y: 710, width: 500, height: 76 }])
  assert.equal(styles['--composer-gap'], '98px')
  assert.equal(styles['--scroll-tail'], '188px')
  scroll.scrollTop = 0
  scroll.scroll({ target: scroll })
  assert.equal(styles['--scroll-tail'], '98px')
  cover([{ x: 1201, y: 500, width: 500, height: 250 }, null])
  assert.equal(styles['--scroll-tail'], '0px')
  cover([])
  assert.equal(app.clearance(), 0)
})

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
  // A text-only standard host gets one readable block and no image.
  assert.equal(text.sent[0].length, 1)
  assert.match(text.sent[0][0].text, /^【CoCut 引用】.*\ncocut_lab_selection id-19$/)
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

test('标准 MCP Apps 宿主收到一行可读引用，只在用户按下时发送，被拒绝时不打扰', async () => {
  const navigator = { userActivation: { isActive: true } }
  let refused = false
  const { sent, posted, traced, status, panel } = await host({
    caps: { updateModelContext: { text: {}, image: {} }, serverTools: {} },
    context: { displayMode: 'inline', containerDimensions: { maxHeight: 600 } },
    navigator,
    refuse: () => refused,
  })
  // The view opens as a strip in the conversation and asks for room.
  assert.equal(posted.find((m) => m.method === 'ui/notifications/size-changed').params.height, 600)
  assert.equal(posted[0].options.includeUserActivation, true)
  const ready = traced.find((t) => t.body.event === 'ready')
  assert.equal(ready.route, 'studio-trace')
  assert.equal(
    JSON.stringify([
      ready.body.host.name,
      ready.body.capabilities,
      ready.body.context,
      ready.body.displayMode,
    ]),
    JSON.stringify(['Host', ['updateModelContext', 'serverTools'], ['text', 'image'], 'inline'])
  )
  // Codex gets structured chips and never the hook. Everyone else gets both.
  assert.equal(panel.handsOver(), true)
  panel.send(pick(1), 'data:image/jpeg;base64,/9j/AAAA')
  await flush()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].length, 1)
  assert.match(sent[0][0].text, /^【CoCut 引用】\d+ 项\ncocut_lab_selection id-1$/)
  assert.deepEqual(status, ['sending', 'context'])
  // A reload repeats the selection with no press behind it. The box keeps it.
  navigator.userActivation.isActive = false
  panel.send(pick(1))
  await flush()
  assert.equal(sent.length, 1)
  assert.equal(status.at(-1), 'context')
  assert.equal(panel.needsPress(), true)
  // A new pick whose press has lapsed cannot be attached, and the earlier
  // one must not stay in the box as if it were current.
  panel.send(pick(2))
  await flush()
  assert.deepEqual(sent, [sent[0], []])
  assert.equal(status.at(-1), 'idle')
  // Clearing the selection always goes through.
  panel.send(null)
  await flush()
  assert.deepEqual(sent.at(-1), [])
  navigator.userActivation.isActive = true
  refused = true
  panel.send(pick(3))
  await flush()
  assert.equal(status.at(-1), 'refused')
  assert.deepEqual(
    traced.filter((t) => t.body.event === 'context').map((t) => t.body.ok),
    [true, true, false]
  )
  assert.equal((await host()).panel.handsOver(), false)
})

test('豆包用自己的槽位收引用：每条带标题，不需要按下，不带本地路径，状态为已附到输入框', async () => {
  const { sent, status, panel } = await host({
    caps: {
      updateModelContext: { text: {} },
      serverTools: {},
      experimental: { 'doubao/modelContext': {}, 'doubao/ui': {} },
    },
    // No press behind the pick, as after an agent's edit reloads the view.
    navigator: { userActivation: { isActive: false } },
    name: 'Doubao',
  })
  assert.deepEqual([panel.handsOver(), panel.needsPress()], [false, false])
  panel.send(pick(1))
  await flush()
  assert.equal(sent.length, 1)
  assert.ok(sent[0].length >= 1)
  for (const block of sent[0]) {
    assert.equal(block.type, 'text')
    assert.ok(block._meta['doubao/title'].length > 0)
    assert.ok(!block.text.includes('/private/'))
    assert.equal(JSON.parse(block.text).selectionId, 'id-1')
  }
  assert.deepEqual(status, ['sending', 'accepted'])
  panel.send(null)
  await flush()
  assert.deepEqual(sent.at(-1), [])
})

test('豆包里刚打开的面板请求一次展开到侧栏，历史里重画的卡片不请求', async () => {
  const caps = { experimental: { 'doubao/modelContext': {}, 'doubao/ui': {} } }
  const asks = (view) => view.posted.filter((m) => m.method === 'ui/request-display-mode').length
  const fresh = await host({ caps, context: { displayMode: 'inline' }, name: 'Doubao' })
  assert.equal(asks(fresh), 0)
  fresh.dispatch({
    method: 'ui/notifications/tool-result',
    params: { structuredContent: { requestedAt: Date.now() } },
  })
  fresh.dispatch({
    method: 'ui/notifications/tool-result',
    params: { structuredContent: { requestedAt: Date.now() } },
  })
  assert.equal(asks(fresh), 1)
  const old = await host({ caps, context: { displayMode: 'inline' }, name: 'Doubao' })
  old.dispatch({
    method: 'ui/notifications/tool-result',
    params: { structuredContent: { requestedAt: Date.now() - 300000 } },
  })
  assert.equal(asks(old), 0)
  // Another host never gets the request on its own.
  const other = await host({
    caps: { updateModelContext: { text: {} }, serverTools: {} },
    context: { displayMode: 'inline', availableDisplayModes: ['inline', 'fullscreen'] },
  })
  other.dispatch({
    method: 'ui/notifications/tool-result',
    params: { structuredContent: { requestedAt: Date.now() } },
  })
  assert.equal(asks(other), 0)
})

test('Claude 同时声明 Codex 式的槽位时仍按标准宿主处理：可内嵌、撑高、发可读文本', async () => {
  const navigator = { userActivation: { isActive: true } }
  const { posted, sent, traced, panel, changed } = await host({
    name: 'Claude',
    caps: { updateModelContext: { text: {} }, serverTools: {}, experimental: { [slot]: {} } },
    // Claude does not say which mode a view starts in. A short frame is a strip.
    context: { availableDisplayModes: ['inline', 'fullscreen'], [slot]: null },
    height: 110,
    location: { origin: 'null', ancestorOrigins: ['https://claude.ai'] },
    noResources: true,
    navigator,
  })
  const init = posted.find((m) => m.method === 'ui/initialize').params
  assert.equal(
    JSON.stringify(init.appCapabilities),
    '{"availableDisplayModes":["inline","fullscreen"],"preferredDisplayMode":"fullscreen"}'
  )
  assert.equal(posted.find((m) => m.method === 'ui/notifications/size-changed').params.height, 720)
  assert.equal(traced.find((t) => t.body.event === 'ready').body.displayMode, 'inline')
  assert.equal(panel.needsPress(), true)
  panel.send(pick(1))
  await flush()
  assert.match(sent[0][0].text, /^【CoCut 引用】/)
  // What Claude keeps for its own reading is not a row of chips to prune.
  await changed([], 'kept')
  assert.equal(sent.length, 1)
  // Codex and every other host still get a full-size view only.
  const codex = await host()
  assert.equal(
    JSON.stringify(codex.posted.find((m) => m.method === 'ui/initialize').params.appCapabilities),
    '{"availableDisplayModes":["fullscreen"]}'
  )
  assert.equal(codex.panel.needsPress(), false)
})

test('只让视图调工具的宿主从工具通道读工程数据，其余宿主照旧读资源', async () => {
  // Claude desktop: a view reads nothing but its own page, and calls tools.
  const standard = await host({ caps: { updateModelContext: { text: {} } }, noResources: true })
  assert.deepEqual(standard.paths.slice(0, 2), ['tool:binding', 'tool:studio/state'])
  assert.ok(standard.paths.every((p) => p.startsWith('tool:')))
  assert.match(standard.app.diagnose(), /^面板 \d+ · 工具通道 · Host 1 · updateModelContext/)
  // The host carries calls one by one. What the person did goes ahead of the
  // reads that are waiting, and those travel in one call.
  const before = standard.calls.length
  const wrote = standard.traced.length
  await Promise.all([
    standard.app.api('still', { frame: 1 }),
    standard.app.api('still', { frame: 2 }),
    standard.app.api('still', { frame: 3 }),
    standard.app.api('action', { action: 'focus', picks: {} }),
  ])
  assert.deepEqual(standard.calls.slice(before), [3])
  assert.equal(standard.traced.at(-1).route, 'studio-focus')
  assert.equal(standard.traced.length, wrote + 1)
  // A host that says nothing about itself is tried the usual way first.
  const quiet = await host({ caps: {}, noResources: true })
  assert.deepEqual(quiet.paths.slice(0, 3), [
    'cocut-lab://editor/binding',
    'tool:binding',
    'tool:studio/state',
  ])
  assert.ok((await host()).paths.every((p) => p.startsWith('cocut-lab://editor/')))
  // What the host says about a refused call reaches the person as it is.
  await assert.rejects(
    host({ caps: { updateModelContext: { text: {} } }, refuseCalls: 'a permission rule denies it' }),
    /The tool did not run: a permission rule denies it/
  )
})
