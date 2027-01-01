import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { change, selection, scoped, time } from '../web/core.js'
import { render } from '../render.js'
import { createNative } from '../native.js'
import { run, ff } from '../../lib/media.js'
const fixture = () => ({
  id: 'demo',
  revision: 1,
  rate: '30/1',
  width: 180,
  height: 320,
  frames: 180,
  tracks: [
    { id: 'main', name: '主视频', type: 'video' },
    { id: 'music', name: '音乐', type: 'audio' },
  ],
  assets: [
    { id: 'material', file: 'take.mp4', kind: 'video', frames: 600 },
    { id: 'sound', file: 'sound.wav', kind: 'audio', frames: 240 },
  ],
  clips: [
    { id: 'second', asset: 'material', at: 0, from: 180, frames: 60, type: 'video', track: 'main' },
    { id: 'first', asset: 'material', at: 60, from: 0, frames: 80, type: 'video', track: 'main' },
    { id: 'repeat', asset: 'material', at: 140, from: 180, frames: 40, type: 'video', track: 'main' },
    { id: 'music', asset: 'sound', at: 30, from: 40, frames: 100, type: 'audio', track: 'music' },
  ],
})
test('跨轨框选逐项求交，成片时间与原素材时间独立', () => {
  const { items } = selection(fixture(), { second: [45, 75], first: [45, 75], music: [45, 75] })
  assert.deepEqual(
    items.map((i) => [i.timeline.start, i.timeline.endExclusive, i.source.start, i.source.endExclusive]),
    [
      [45, 60, 225, 240],
      [60, 75, 0, 15],
      [45, 75, 55, 85],
    ]
  )
})
test('重用同一素材不会混淆两次放置', () => {
  const { items } = selection(fixture(), { second: null, repeat: null })
  assert.equal(items[0].source.start, items[1].source.start)
  assert.notEqual(items[0].timeline.start, items[1].timeline.start)
})
test('分数帧率和单帧区间保留精度', () => {
  assert.equal(time(30000, '30000/1001'), '16:41.000')
  assert.equal(selection(fixture(), { second: [59, 60] }).items[0].frames, 1)
  assert.throws(() => selection(fixture(), { second: [60, 70] }))
  assert.throws(() => selection(fixture(), { first: [60.5, 61] }))
})
test('仅修改所选部分，保留两边帧号和原对象', () => {
  const p = fixture(),
    ctx = selection(p, { first: [70, 95] })
  const next = change(p, scoped(p, ctx, [{ id: 'first', values: { gain: 0.3 } }]))
  const spans = next.clips
    .filter((c) => c.track === 'main' && c.at >= 60 && c.at < 140)
    .sort((a, b) => a.at - b.at)
  assert.deepEqual(
    spans.map((c) => [c.at, c.from, c.frames, c.gain]),
    [
      [60, 0, 10, undefined],
      [70, 10, 25, 0.3],
      [95, 35, 45, undefined],
    ]
  )
  assert.equal(p.clips.length, 4)
})
test('拒绝越界、未选对象、越权移动及锁定轨道', () => {
  const p = fixture(),
    ctx = selection(p, { first: [70, 95] })
  assert.throws(() => scoped(p, ctx, [{ id: 'second', values: { gain: 0.4 } }]))
  assert.throws(() => change(p, scoped(p, ctx, [{ id: 'first', values: { at: 20 } }])))
  assert.throws(() => change(p, [{ action: 'set', id: 'first', range: [55, 65], values: { gain: 1 } }]))
  assert.throws(() => change(p, [{ action: 'set', id: 'first', values: { frames: 100 } }]))
  p.tracks[0].locked = true
  assert.throws(() => change(p, [{ action: 'remove', id: 'first' }]))
})
test('陌生类型复用空闲轨道，时间冲突时加轨', () => {
  const op = (at) => ({ action: 'add', type: 'my.chart', at, frames: 15, values: { text: '收入' } })
  const p = change(fixture(), [op(0), op(15), op(10)])
  assert.equal(p.tracks.length, 4)
  assert.equal(p.clips[4].track, p.clips[5].track)
  assert.notEqual(p.clips[4].track, p.clips[6].track)
})
test('批量操作中任一步出错时不改变原工程', () => {
  const p = fixture()
  assert.throws(() =>
    change(p, [
      { action: 'remove', id: 'first' },
      { action: 'set', id: 'second', values: { gain: -5 } },
    ])
  )
  assert.deepEqual(p, fixture())
})
async function service(t) {
  const dir = await mkdtemp(join(tmpdir(), 'lab-'))
  await mkdir(join(dir, 'media'))
  await writeFile(join(dir, 'start.json'), JSON.stringify(fixture()))
  const child = spawn(process.execPath, ['lab/server.js', dir], { stdio: ['ignore', 'pipe', 'inherit'] })
  t.after(async () => {
    child.kill()
    await rm(dir, { recursive: true, force: true })
  })
  await once(child.stdout, 'data')
  const url = await readFile(join(dir, 'endpoint'), 'utf8')
  const call = async (body, route = 'action') => {
    const r = await fetch(
      url + route,
      body
        ? {
            method: 'POST',
            headers: { 'X-Cocut': '1' },
            body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
          }
        : {}
    )
    const data = await r.json()
    if (!r.ok) throw Error(data.error)
    return data
  }
  return { call, dir, url }
}
test('两个客户端并发提案，逐项应用，互不覆盖，撤销重做可落盘', async (t) => {
  const { call, dir } = await service(t)
  const sel = await call({ action: 'focus', picks: { first: null, music: [40, 50] }, revision: 1 })
  const propose = (id) =>
    call({
      action: 'propose',
      actor: id,
      revision: 1,
      selectionId: sel.selectionId,
      edits: [{ id, values: { gain: 0.1 } }],
    })
  const [a, b] = await Promise.all([propose('first'), propose('music')])
  assert.equal((await call(null, 'state')).p.revision, 1)
  await call({ action: 'accept', id: a.proposal })
  await call({ action: 'accept', id: b.proposal })
  assert.equal((await call({ action: 'undo', revision: 3 })).author, 'ai')
  assert.equal((await call({ action: 'redo', revision: 4 })).author, 'ai')
  const p = JSON.parse(await readFile(join(dir, 'session.json'), 'utf8')).p
  assert.equal(p.clips.filter((c) => c.gain === 0.1).length, 2)
  assert.equal(p.revision, 5)
})
test('同一片段冲突提案失效，旧选区和旧版本均无法提交', async (t) => {
  const { call } = await service(t)
  const start = async (id) => call({ action: 'focus', revision: 1, picks: { [id]: null } })
  const old = await start('music'),
    cur = await start('first')
  const proposal = (sel) =>
    call({
      action: 'propose',
      revision: 1,
      selectionId: sel.selectionId,
      edits: [{ id: 'first', values: { gain: 0.5 } }],
    })
  await assert.rejects(proposal(old))
  const a = await proposal(cur),
    b = await proposal(cur)
  await call({ action: 'accept', id: a.proposal })
  await assert.rejects(call({ action: 'accept', id: b.proposal }))
  await assert.rejects(proposal(cur))
})
test('注册类型并实际上传视频，验收轨道颜色、素材及提案替换', async (t) => {
  const { call } = await service(t)
  await call({
    action: 'plugin',
    revision: 1,
    plugin: { type: 'data-viz', label: '数据动画', color: '#aa00bb' },
  })
  const m = await call(await readFile('examples/dawn.mp4'), 'upload?name=test.mp4&type=data-viz')
  await call({ action: 'apply', revision: 3, ops: [{ action: 'add', asset: m.id, at: 0, frames: 10 }] })
  const p = (await call(null, 'state')).p
  assert.equal(p.tracks[0].name, '数据动画')
  assert.equal(p.tracks[0].color, '#aa00bb')
  assert.equal(p.clips.at(-1).asset, m.id)
  const sel = await call({ action: 'focus', picks: { second: [5, 15] }, revision: p.revision })
  const r = await call({
    action: 'propose',
    revision: p.revision,
    selectionId: sel.selectionId,
    edits: [{ id: 'second', values: { asset: m.id } }],
  })
  await call({ action: 'accept', id: r.proposal })
  const c = (await call(null, 'state')).p.clips.find((c) => c.id === 'second')
  assert.deepEqual([c.at, c.from, c.frames, c.asset], [5, 0, 10, m.id])
})
test('导出两个镜头并逐帧检查第二段不会黑屏', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'lab-export-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'media'))
  await writeFile(join(dir, 'media/take.mp4'), await readFile('examples/first-light.mp4'))
  const p = fixture()
  p.frames = 60
  p.clips = p.clips.slice(0, 2)
  Object.assign(p.clips[0], { at: 0, from: 72, frames: 30 })
  Object.assign(p.clips[1], { at: 30, from: 102, frames: 30 })
  const dest = join(dir, 'check.mp4')
  const info = await render(p, dir, dest)
  assert.equal(info.frames, 60)
  const chunks = []
  await run(
    ff,
    ['-loglevel', 'error', '-i', dest, '-vf', 'scale=1:1,format=gray', '-f', 'rawvideo', 'pipe:1'],
    { data: (d) => chunks.push(d) }
  )
  const bytes = Buffer.concat(chunks)
  assert.equal(bytes.length, 60)
  assert(bytes.every((x) => x > 8))
})
test('真实 MCP stdio 能读取 1 帧选区并仅提交待审提案', async (t) => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js')
  const { call, dir } = await service(t)
  const client = new Client({ name: 'lab-test', version: '1.0' })
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: ['lab/mcp.js'], env: { COCUT_LAB: dir } })
  )
  t.after(() => client.close())
  await call({ action: 'focus', picks: { first: [75, 76] }, revision: 1 })
  const response = await client.callTool({ name: 'cocut_lab_selection', arguments: {} })
  const { items, revision, selectionId } = JSON.parse(response.content[0].text)
  assert.equal(items[0].frames, 1)
  assert.equal(items[0].source.start, 15)
  const proposed = await client.callTool({
    name: 'cocut_lab_propose',
    arguments: {
      revision,
      selectionId,
      label: '降低音量',
      edits: [{ id: 'first', values: { gain: 0.3 } }],
    },
  })
  assert(!proposed.isError)
  const state = await call(null, 'state')
  assert.equal(state.p.revision, 1)
  assert.deepEqual(state.pending[0].ops[0].range, [75, 76])
  assert.deepEqual((await client.listTools()).tools.map((t) => t.name).sort(), [
    'cocut_lab_propose',
    'cocut_lab_selection',
  ])
})

test('MCP App 线程入口、无嵌套页面、真实选区和过期引用', async (t) => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js')
  const { call, dir, url } = await service(t)
  const client = new Client({ name: 'lab-panel-test', version: '1.0' })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['lab/mcp.js', '--app'],
      env: { COCUT_LAB: dir },
    })
  )
  t.after(() => client.close())
  const tools = (await client.listTools()).tools
  const entry = tools.find((t) => t._meta?.['openai/ui']?.entrypoints?.[0].type === 'thread')
  assert.equal(client.getServerVersion().name, 'cocut-lab')
  assert.equal(client.getServerVersion().title, 'CoCut')
  assert.match(client.getInstructions(), /@CoCut\b/)
  assert.equal(entry.title, 'CoCut')
  assert.equal(entry.name, 'cocut_lab_panel')
  assert.equal(entry._meta.ui.resourceUri, 'ui://cocut-lab/panel-097.html')
  // The page and its address change together, so a host cannot show a kept copy.
  assert.match(createNative.toString(), /const build = '097'/)
  const {
    contents: [app],
  } = await client.readResource({ uri: entry._meta.ui.resourceUri })
  assert.match(app.text, /<title>CoCut · 多轨剪辑台<\/title>/)
  assert.match(app.text, /ui\/update-model-context/)
  for (const old of [
    'ui://cocut-lab/panel-070.html',
    'ui://cocut-lab/panel-090.html',
    'ui://cocut-lab/panel-091.html',
    'ui://cocut-lab/panel-097.html',
    'ui://cocut-lab/panel-097.html',
    'ui://cocut-lab/panel-097.html',
  ]) {
    assert.deepEqual((await client.readResource({ uri: old })).contents[0], { ...app, uri: old })
  }
  await assert.rejects(client.readResource({ uri: 'ui://cocut-lab/panel-unknown.html' }))
  assert.deepEqual(app._meta.ui.csp, { resourceDomains: ['blob:'] })
  assert.doesNotMatch(app.text, /<iframe|127\.0\.0\.1|id="prompt"|<script[^>]+src=/)
  const { Script } = await import('node:vm')
  new Script(app.text.split('<script>')[1].split('</script>')[0])
  assert.deepEqual(tools.find((t) => t.name === 'cocut_lab_editor')._meta.ui.visibility, ['app'])
  const launch = await client.callTool({ name: entry.name, arguments: {} })
  assert.equal(launch.content[0].text, 'CoCut')
  const shortcut = tools.find((t) => t._meta?.['openai/ui']?.entrypoints?.[0].type === 'file')
  assert.equal(shortcut.title, 'CoCut')
  assert.deepEqual(shortcut._meta['openai/ui'].entrypoints[0].extensions, ['.cocutlab'])
  for (const name of ['CoCut.cocutlab', 'CoCut Lab.cocutlab']) {
    const viaFile = await client.callTool({
      name: shortcut.name,
      arguments: { file: { name, resourceUri: 'host-resource://lab' } },
    })
    // Each opening carries its own time. The project it names is the same.
    const named = ({ requestedAt, ...rest }) => rest
    assert.deepEqual(named(viaFile.structuredContent), named(launch.structuredContent))
    assert.ok(Number.isSafeInteger(launch.structuredContent.requestedAt))
  }
  assert.equal(launch.structuredContent.project, 'demo')
  assert(!JSON.stringify(launch).includes(url))
  assert.match((await fetch(url)).headers.get('content-security-policy'), /frame-ancestors 'none'/)
  const read = async (path) =>
    JSON.parse((await client.readResource({ uri: 'cocut-lab://editor/' + path })).contents[0].text)
  const state = await read('state')
  assert.equal(state.p.id, 'demo')
  assert.equal(await read('changed/' + state.stamp), false)
  await assert.rejects(read('media/start.json/0'))
  await assert.rejects(read('media/..%2Fstart.json/0'))
  const action = (body) =>
    client.callTool({ name: 'cocut_lab_editor', arguments: { route: 'action', body } })
  const focus = await action({ action: 'focus', revision: 1, picks: { first: [75, 76], music: [75, 76] } })
  const s = JSON.parse(focus.content[0].text)
  assert.equal((await read('selection')).selectionId, s.selectionId)
  const data = JSON.parse(
    (await client.readResource({ uri: 'cocut://projects/demo/selection' })).contents[0].text
  )
  assert.deepEqual(
    data.references.map((r) => [r.clip, r.at, r.endExclusive, r.from]),
    [
      ['first', 75, 76, 15],
      ['music', 75, 76, 85],
    ]
  )
  const get = () =>
    client.callTool({
      name: 'cocut_lab_selection',
      arguments: { selectionId: s.selectionId, project: s.project },
    })
  assert(!(await get()).isError)
  await call({ action: 'focus', revision: 1, picks: { second: null } })
  assert.equal((await get()).isError, true)
})

test('桌面版分块导入，读取预览与变更，保留原始视频', async (t) => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js')
  const { dir } = await service(t)
  const client = new Client({ name: 'desktop-test', version: '1.0' })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['lab/mcp.js', '--app'],
      env: { COCUT_LAB: dir },
    })
  )
  t.after(() => client.close())
  const read = async (path) =>
    JSON.parse((await client.readResource({ uri: 'cocut-lab://editor/' + path })).contents[0].text)
  const initial = await read('state')
  const raw = await readFile('examples/dawn.mp4')
  const step = 128 * 1024
  let item
  for (let at = 0; at < raw.length; at += step) {
    const body = {
      at,
      token: item?.token,
      done: at + step >= raw.length,
      name: 'test.mp4',
      type: '',
      data: raw.subarray(at, at + step).toString('base64'),
    }
    const res = await client.callTool({ name: 'cocut_lab_editor', arguments: { route: 'upload', body } })
    assert(!res.isError, res.content[0].text)
    item = JSON.parse(res.content[0].text)
  }
  assert.equal(await read('changed/' + initial.stamp), true)
  assert.deepEqual(await readFile(join(dir, 'media', item.file)), raw)
  const data = await read('media/' + item.file + '/0')
  assert.equal(data.mime, 'video/mp4')
  assert.equal(Buffer.from(data.data, 'base64').toString('ascii', 4, 8), 'ftyp')
  await assert.rejects(read('media/' + item.file + '/' + data.count))
  assert.equal((await read('media/' + item.poster + '/0')).mime, 'image/jpeg')
})

test('插件直接传递精确选区，忽略回声及其他窗口，响应宿主移除', async () => {
  const { createNative } = await import('../native.js')
  const { references } = await import('../web/references.js')
  const { runInNewContext } = await import('node:vm')
  const slot = 'openai/modelContext',
    sent = [],
    removed = [],
    status = []
  let message
  const parent = {
    postMessage(req) {
      if (!req.id) return
      if (req.method === 'ui/update-model-context') sent.push(req.params.content)
      const result =
        req.method === 'resources/read'
          ? { contents: [{ text: 'false' }] }
          : req.method === 'ui/initialize'
            ? { hostCapabilities: { experimental: { [slot]: {} } } }
            : { _meta: { [slot]: { updateId: 'ack' } } }
      queueMicrotask(() =>
        message({
          source: parent,
          origin: 'https://host.test',
          data: { jsonrpc: '2.0', id: req.id, result },
        })
      )
    },
  }
  const app = runInNewContext('(' + createNative.toString() + ')(references)', {
    window: { parent, addEventListener: (name, fn) => (message = fn) },
    references,
    document: {
      getElementById() {
        return {}
      },
    },
    setTimeout: () => 0,
    clearTimeout() {},
  })
  const panel = app.connectPanel({
    onStatus: (s) => status.push(s),
    onRemove: (id, keys) => removed.push([id, ...keys]),
  })
  await app.start(async () => {})
  const s = { ...selection(fixture(), { first: [75, 76], music: [75, 76] }), selectionId: 'id' }
  const next = () => new Promise((done) => setImmediate(done))
  panel.send(s)
  await next()
  assert.deepEqual(sent[0], references(s))
  assert.equal(status.at(-1), 'accepted')
  const update = (updateId, source = parent) =>
    message({
      origin: 'https://host.test',
      source,
      data: {
        jsonrpc: '2.0',
        method: 'ui/notifications/host-context-changed',
        params: { [slot]: { updateId, content: sent[0].slice(1) } },
      },
    })
  update('ack')
  update('other', {})
  await next()
  assert.equal(removed.length, 0)
  update('dismiss')
  await next()
  assert.deepEqual(removed, [['id', 'music']])
  panel.send(null)
  await next()
  assert.equal(sent.at(-1).length, 0)
})

test('Studio 原工程入口与跨进程回读保留跨剪点的源片坐标，换版后引用跟到新版本', async (t) => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js')
  const { references } = await import('../web/references.js')
  const { randomUUID } = await import('node:crypto')
  const tmp = await mkdtemp(join(tmpdir(), 'cocut-studio-'))
  t.after(() => rm(tmp, { recursive: true, force: true }))
  const id = randomUUID(),
    dir = join(tmp, '.cocut', id)
  const put = (name, data) => writeFile(join(dir, name), JSON.stringify(data))
  const meta = { width: 320, height: 180, frames: 120, rate: '30/1', audio: 'aac' }
  for (const v of ['v6', 'v7']) {
    await mkdir(join(dir, v), { recursive: true })
    await put(v + '/edit.json', {
      rate: meta.rate,
      frames: 120,
      spans: [
        { at: 0, from: 5, to: 65 },
        { at: 60, from: 130, to: 190 },
      ],
      captions: [{ id: 42, start: 1, end: 3, text: '跨两个镜头的字幕' }],
      storyboard: {
        shots: [{ at: 15, frames: 40, zoom: 1.2 }],
        sounds: [{ time: 1, type: 'tap', gain: 0.4 }],
      },
    })
    await put(v + '/verification.json', { video: meta })
    await writeFile(join(dir, v, 'cut.mp4'), 'render')
  }
  await put('analysis.json', { meta: { ...meta, frames: 200 } })
  await put('library.json', { items: [] })
  await writeFile(join(tmp, 'original.mp4'), 'video')
  const project = { name: 'Studio 原工程', version: 6, path: join(tmp, 'original.mp4'), size: 5 }
  await put('project.json', project)
  const connect = async (app) => {
    const client = new Client({ name: 'studio-read', version: '1' })
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['lab/mcp.js', ...(app ? ['--app'] : [])],
        env: { COCUT_STUDIO_PROJECT: dir, COCUT_STUDIO_CACHE: join(tmp, 'cache') },
      })
    )
    t.after(() => client.close())
    return client
  }
  const app = await connect(true),
    model = await connect(false)
  for (const name of ['cocut_lab_open', 'cocut_lab_panel'])
    assert.equal((await app.callTool({ name, arguments: {} })).structuredContent.project, id)
  const read = async (path) =>
    JSON.parse((await app.readResource({ uri: 'cocut-lab://editor/studio/' + path })).contents[0].text)
  const { p, stamp } = await read('state')
  assert.equal(p.version, 6)
  assert.equal(p.id, id)
  assert.equal(p.render, 'cut-v6.mp4')
  assert.equal(JSON.stringify(p).includes(tmp), false)
  await assert.rejects(read('media/' + stamp + '/project.json/0'))
  const focus = (body) =>
    app.callTool({ name: 'cocut_lab_editor', arguments: { route: 'studio-focus', body } })
  const body = { project: id, revision: 6, picks: { 'caption-0': [54, 67], s1: [54, 67] } }
  const result = await focus(body)
  const selectionId = JSON.parse(result.content[0].text).selectionId
  const get = () => model.callTool({ name: 'cocut_lab_selection', arguments: { project: id, selectionId } })
  const saved = JSON.parse((await get()).content[0].text)
  const refs = references(saved).map((b) => JSON.parse(b.text).cocut)
  assert.equal(refs[0].cue, 42)
  assert.equal(refs[0].text, '跨两个镜头的字幕')
  assert.deepEqual(
    refs[0].sources.map((s) => [s.source.start, s.source.endExclusive]),
    [
      [59, 65],
      [130, 137],
    ]
  )
  assert.deepEqual([refs[1].trackId, refs[1].at, refs[1].endExclusive, refs[1].from], ['v1', 60, 67, 130])
  assert.equal((await focus({ ...body, project: randomUUID() })).isError, true)
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'project.json'))), project)
  await t.test('同一 Studio 工程能从原生面板和模型回读同一组引用，拒绝跨工程和过期编号', async (t) => {
    const { studioPanel } = await import('../studio-panel.js')
    const { realpath } = await import('node:fs/promises')
    const { Script } = await import('node:vm')
    for (const [key, value] of Object.entries({
      COCUT_STUDIO_PROJECT: dir,
      COCUT_STUDIO_CACHE: join(tmp, 'cache'),
    })) {
      const prev = process.env[key]
      t.after(() => {
        if (prev === undefined) delete process.env[key]
        else process.env[key] = prev
      })
      process.env[key] = value
    }
    const job = { id, dir: await realpath(dir), p: project }
    const linked = await studioPanel({ jobs: new Map([[id, job]]) })
    const html = await linked.html()
    assert.ok(html.includes(id))
    new Script(html.split('<script>')[1].split('</script>')[0])
    assert.deepEqual((await linked.selection(id, selectionId)).references, refs)
    assert.equal(await linked.selection(randomUUID(), selectionId), null)
    assert.equal(await linked.selection(id, randomUUID()), null)
    assert.equal(await studioPanel({ jobs: new Map([[id, { ...job, dir: tmp }]]) }), undefined)
  })
  await put('project.json', { ...project, version: 7 })
  assert.equal(await read('changed/' + stamp), true)
  // The reference follows its clips into the new version and says so.
  const moved = JSON.parse((await get()).content[0].text)
  assert.deepEqual([moved.selectionId, moved.version, moved.rebasedFrom], [selectionId, 7, 6])
  assert.equal((await focus(body)).isError, true)
})
