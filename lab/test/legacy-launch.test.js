import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { createNative } from '../native.js'

const movie = '769a1e5e-39ca-8e09-a874-a222cacb24ca'
const other = '455cd30b-9d2c-817a-9e1e-e77909af1a0a'
const studio = '7b017321-88dc-4cf3-b55f-12b7a2d71a82'
const fallback = { structuredContent: { defaultProject: true, project: studio } }
const path = (id) => '/video/' + id
const tick = () => new Promise((resolve) => setImmediate(resolve))

// Exercise the bundled (stringified) client with the desktop file/URL protocol.
// A legacy global link still returns the default timeline from tools/call({}).
function viewer({ link, result = fallback, bound = 'launch', wrongState, initialFile, offline } = {}) {
  const reads = [],
    writes = [],
    shown = []
  let receive,
    dirty = false,
    dialog
  const send = (data) =>
    receive({ source: parent, origin: 'https://host.test', data: { jsonrpc: '2.0', ...data } })
  const parent = {
    postMessage({ method, id, params }) {
      if (method === 'ui/initialize') {
        const hostContext = link === undefined ? {} : { 'openai/deepLink': link }
        send({ id, result: { hostContext } })
      } else if (method === 'ui/notifications/initialized') {
        if (initialFile)
          send({ method: 'ui/notifications/tool-input', params: { arguments: { file: initialFile } } })
        send({ method: 'ui/notifications/tool-result', params: result })
      } else if (method === 'resources/read') {
        const { uri } = params
        reads.push(uri)
        const project = uri.match(/\/video\/([^/]+)\//)?.[1] || studio
        if (offline === project) return send({ id, error: { message: '工程已离线' } })
        const value =
          uri === initialFile?.resourceUri
            ? { cocut: 1, project: studio }
            : uri.endsWith('/binding')
              ? true
              : { p: { id: wrongState || project }, stamp: project + '-v1' }
        send({ id, result: { contents: [{ uri, text: JSON.stringify(value) }] } })
      } else if (method === 'tools/call') {
        writes.push(params.arguments.body.project)
        send({ id, result: { content: [{ text: '{}' }] } })
      }
    },
  }
  const document = {
    body: {
      append: (node) => {
        dialog = node
      },
    },
    createElement: () => ({
      showModal() {},
      remove() {
        dialog = null
      },
      append(message, button) {
        this.textContent = message.textContent
        this.button = button
      },
    }),
    getElementById: () => ({}),
  }
  const panel = runInNewContext('(' + createNative.toString() + ')(() => [], bound)', {
    bound,
    Event,
    URL,
    document,
    window: {
      parent,
      addEventListener: (method, cb) => {
        if (method === 'message') receive = cb
      },
      dispatchEvent: (event) => !(event.type === 'beforeunload' && dirty),
    },
    setTimeout() {},
    clearTimeout() {},
  })
  return {
    reads,
    writes,
    shown,
    document,
    start: () => panel.start(async () => shown.push((await panel.api('state')).p.id)),
    edit: (project) => panel.api('action', { action: 'undo', project }),
    navigate: (url) => send({ method: 'openai/notifications/navigate', params: { url } }),
    legacy: (url) =>
      send({ method: 'ui/notifications/host-context-changed', params: { 'openai/deepLink': { url } } }),
    dirty: () => {
      dirty = true
    },
    notice: () => dialog,
  }
}

test('旧全局链接从 hostContext 定位视频，覆盖无参数工具返回的默认绑定', async () => {
  const url = new URL(
    'codex://plugins/cocut-lab@cocut-lab-local/app/cocut_lab_open?path=' + encodeURIComponent(path(movie))
  )
  const app = viewer({ link: { url: url.searchParams.get('path') } })
  await app.start()
  assert.deepEqual(app.shown, [movie])
  assert.deepEqual(app.reads, ['cocut-lab://editor/video/' + movie + '/studio/state'])
  await assert.rejects(app.edit(studio), /工程已变化/)
  await app.edit(movie)
  assert.deepEqual(app.writes, [movie])
})

test('畸形路由、非 v8 编号、冲突的工具结果和错误的实际工程都拒绝读写', async () => {
  for (const link of [
    null,
    {},
    { url: '' },
    { url: path(studio) },
    { url: path(movie) + '/x' },
    { url: path(movie) + '?x=1' },
    { url: '/video/../' + movie },
    { url: '/video/%2F' + movie },
  ]) {
    const app = viewer({ link })
    await assert.rejects(app.start(), /链接无效/)
    assert.deepEqual(app.reads, [])
    await assert.rejects(app.edit(studio), /已暂停/)
  }
  for (const result of [
    { structuredContent: { project: other } },
    { structuredContent: { project: movie }, _meta: { 'cocut/video': other } },
    { ...fallback, _meta: { 'cocut/video': movie } },
  ]) {
    const app = viewer({ link: { url: path(movie) }, result })
    await assert.rejects(app.start(), /不一致/)
    assert.deepEqual(app.reads, [])
  }
  const app = viewer({ link: { url: path(movie) }, wrongState: studio })
  await assert.rejects(app.start(), /工程已变化/)
  await assert.rejects(app.edit(movie), /已暂停/)
})

test('后续导航重新绑定，换工程时禁止误写，重复点击不重载，返回默认解除视频绑定', async () => {
  const app = viewer({ link: { url: '/' } })
  await app.start()
  app.navigate(path(movie))
  await assert.rejects(app.edit(studio), /已暂停/)
  await tick()
  app.navigate(path(movie))
  app.navigate(path(other))
  await tick()
  await assert.rejects(app.edit(movie), /工程已变化/)
  await app.edit(other)
  app.navigate('/')
  await tick()
  await assert.rejects(app.edit(other), /工程已变化/)
  await app.edit(studio)
  assert.deepEqual(app.shown, [studio, movie, other, studio])
  assert.deepEqual(app.writes, [other, studio])
})

test('目标无效、离线或有未保存输入时保留原页面，明确返回前不能继续写', async () => {
  for (const reason of ['invalid', 'offline', 'dirty']) {
    const app = viewer({ link: { url: path(movie) }, offline: reason === 'offline' ? other : null })
    await app.start()
    if (reason === 'dirty') app.dirty()
    app.navigate(reason === 'invalid' ? '/video/' : path(other))
    await tick()
    assert.deepEqual(app.shown, [movie])
    assert.match(app.notice().textContent, /未切换工程/)
    assert.equal(app.document.body.inert, false)
    await assert.rejects(app.edit(movie), /已暂停/)
    assert.deepEqual(app.writes, [])
    app.notice().button.onclick()
    await app.edit(movie)
    assert.deepEqual(app.writes, [movie])
  }
})

test('连续点击仅最新导航允许写入，同一次导航的兼容通知不会重复加载', async () => {
  const app = viewer()
  await app.start()
  app.navigate(path(movie))
  app.legacy(path(movie))
  app.navigate(path(other))
  app.legacy(path(other))
  await assert.rejects(app.edit(movie), /已暂停/)
  await tick()
  assert.deepEqual(app.shown, [studio, movie, other])
  await assert.rejects(app.edit(movie), /工程已变化/)
  await app.edit(other)
  app.legacy(path(movie))
  await tick()
  assert.deepEqual(app.shown, [studio, movie, other, movie])
  assert.deepEqual(app.writes, [other])
})

test('无 URL 的视频调用、对话面板和 .cocut 绑定保留原行为，后两者不可被导航重定向', async () => {
  const video = viewer({ result: { structuredContent: { project: movie } } })
  await video.start()
  assert.deepEqual(video.shown, [movie])
  for (const config of [
    { bound: null },
    {
      bound: studio,
      result: { _meta: { 'cocut/file': true } },
      initialFile: { name: '旧工程.cocut', resourceUri: 'host-resource://old' },
    },
  ]) {
    const app = viewer({ ...config, link: { url: path(movie) } })
    await app.start()
    app.navigate(path(other))
    await tick()
    assert.deepEqual(app.shown, [studio])
  }
})
