import test from 'node:test'
import assert from 'node:assert/strict'
import {
  cp,
  link,
  mkdtemp,
  mkdir,
  realpath,
  readdir,
  readFile,
  writeFile,
  rm,
  stat,
  symlink,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runInNewContext, Script } from 'node:vm'
import { setTimeout as wait } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { loadImage } from '@napi-rs/canvas'
import { encode, inspect, sound } from '../../lib/media.js'
import { createNative } from '../native.js'
import { save } from '../studio.js'
import pkg from '../../package.json' with { type: 'json' }
import { references } from '../web/references.js'

async function fixture(t) {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'cocut-video-result-')))
  const home = join(folder, 'local')
  const clients = []
  t.after(async () => {
    await Promise.all(clients.map((c) => c.close()))
    // Removing the isolated descriptor retires only this test's listener.
    await rm(folder, { recursive: true, force: true, maxRetries: 3 })
  })
  const connect = async (app = true) => {
    const c = new Client({ name: 'video-test', version: '1.0' })
    clients.push(c)
    await c.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [join(import.meta.dirname, '../mcp.js'), ...(app ? ['--app'] : [])],
        env: { COCUT_LAB_HOME: home, COCUT_STUDIO_CACHE: join(folder, 'cache') },
      })
    )
    return c
  }
  const video = async (name, audio) => {
    const path = join(folder, name)
    await encode([
      '-f',
      'lavfi',
      '-i',
      'testsrc2=s=160x96:r=' + (audio ? '24' : '30000/1001'),
      ...(audio ? ['-f', 'lavfi', '-i', 'sine=frequency=640', '-c:a', 'aac'] : ['-an']),
      '-t',
      '1',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      path,
    ])
    return path
  }
  const c = await connect()
  const call = (name, args = {}) => c.callTool({ name: 'cocut_lab_' + name, arguments: args })
  const read = async (project, path) =>
    JSON.parse(
      (await c.readResource({ uri: 'cocut-lab://editor/video/' + project + '/studio/' + path })).contents[0]
        .text
    )
  const dir = (id) => join(home, 'video-results', id, '.cocut', id)
  return { c, connect, home, folder, call, video, read, dir }
}

function data(result) {
  assert.ok(!result.isError, result.content[0].text)
  return JSON.parse(result.content[0].text)
}

// Exercise the same postMessage bridge that reads the tool result in the
// desktop iframe. Use the real stdio server for each subsequent RPC.
async function openPanel(client, launch) {
  let message
  const notify = (data) =>
    message({ source: parent, origin: 'https://local.test', data: { jsonrpc: '2.0', ...data } })
  const parent = {
    async postMessage({ id, method, params }) {
      if (method === 'ui/notifications/initialized') {
        notify({ method: 'ui/notifications/tool-result', params: launch })
        return
      }
      const result =
        method === 'ui/initialize'
          ? { hostCapabilities: {} }
          : method === 'resources/read'
            ? await client.readResource(params)
            : await client.callTool(params)
      notify({ id, result })
    },
  }
  const panel = runInNewContext('(' + createNative.toString() + ')(references,"launch")', {
    window: { parent, addEventListener: (_, fn) => (message = fn) },
    references,
    document: { getElementById: () => ({}) },
    setTimeout: () => 0,
    clearTimeout() {},
  })
  const state = {}
  await panel.start(async () => Object.assign(state, await panel.api('state')))
  return { panel, state }
}

async function exported(call, project) {
  for (let i = 0; i < 200; i++) {
    const job = data(await call('status', { project })).export
    if (job.status === 'exporting') {
      await wait(50)
      continue
    }
    assert.equal(job.status, 'complete', job.error)
    return job.path
  }
  assert.fail('Export timed out')
}

test('视频结果链接按工程开面板，静音和有声成片独立，回传选区、保存、撤销和导出可跨进程', async (t) => {
  const { c, connect, folder, home, dir, call, video, read } = await fixture(t)
  const tools = (await c.listTools()).tools
  const open = tools.find((tool) => tool.name === 'cocut_lab_open')
  const videoTool = tools.find((tool) => tool.name === 'cocut_lab_video')
  assert.equal(open.title, 'CoCut')
  assert.equal(videoTool.title, '在 CoCut 中剪辑视频')
  const uri = videoTool._meta.ui.resourceUri
  assert.equal(uri, open._meta.ui.resourceUri)
  // A global descriptor can be routed to a server still on the 0.9.3 protocol.
  assert.equal(uri, 'ui://cocut-lab/result-097.html')
  const html = (await c.readResource({ uri })).contents[0]
  assert.equal(html._meta['openai/ui'].preferredDisplayMode, 'fullscreen')
  for (const version of ['090', '091', '092', '093', '094', '095', '096', '097']) {
    const oldUri = 'ui://cocut-lab/result-' + version + '.html'
    assert.deepEqual((await c.readResource({ uri: oldUri })).contents[0], { ...html, uri: oldUri })
  }
  await assert.rejects(c.readResource({ uri: 'ui://cocut-lab/result-unknown.html' }))
  assert.match(html.text, /crewOverlay/)
  assert.match(html.text, /function createArtwork\(/)
  assert.match(html.text, /function arrangeControls\(/)
  assert.match(html.text, /id="libraryPanel" hidden/)
  assert.match(html.text, /id="inspectorPanel"[^>]+hidden/)
  assert.match(html.text, /body\s*\{[^}]*height:\s*100dvh;/)
  assert.match(html.text, /#grid::after\s*\{[^}]*var\(--scroll-tail/)
  assert.doesNotMatch(html.text, /100dvh\s*-\s*var\(--composer-gap|main:has\(#(?:library|inspector)Panel/)
  assert.doesNotMatch(html.text, /id="copy"|v2-fold/)
  // One copy control remains for hosts that cannot attach a pick. It hides
  // itself once the composer acknowledges the reference.
  assert.match(html.text, /\$\('refCopy'\)\.hidden = \['accepted', 'context'\]\.includes\(composer\)/)
  assert.doesNotMatch(html.text, /剪辑更多|剪映 PC|id="codePanel"/)
  assert.match(html.text, /'video\/' \+ videoProject/)
  assert.doesNotMatch(html.text, /<iframe|127\.0\.0\.1/)
  new Script(html.text.split('<script>')[1].split('</script>')[0])
  const silent = await video('静音.mov', false)
  const first = await call('video', { path: silent })
  const { project: old } = first.structuredContent
  assert.equal(first.structuredContent.audio, false)
  assert.equal(first.structuredContent.rate, '30000/1001')
  const binding = join(home, 'studio-binding.json')
  await writeFile(binding, JSON.stringify({ directory: dir(old) }))
  const before = await readFile(binding, 'utf8')
  const { structuredContent } = await call('open')
  assert.equal((await openPanel(c, { structuredContent })).state.p.id, old)
  const path = await video('有声 练习.mp4', true)
  const bytes = await readFile(path)
  const blend = join(folder, '源场景.blend')
  await writeFile(blend, 'BLENDER')
  const blender = { path: blend, fps: 48, frameStart: 100, offsetSeconds: 0.25, shot: '近景' }
  const result = await call('video', { path, name: '合成练习', blender })
  assert.ok(!result.isError, result.content[0].text)
  const { project, launchUrl } = result.structuredContent
  assert.notEqual(project, old)
  assert.equal(result.content[0].text, '[在 CoCut 中打开并剪辑](' + launchUrl + ')')
  const url = new URL(launchUrl)
  assert.equal(url.hostname, '127.0.0.1')
  assert.equal(url.protocol, 'http:')
  assert.equal(url.pathname.split('/')[2], project)
  assert.equal(url.search, '')
  assert.ok(!JSON.stringify(result).includes(folder))
  const route = '/video/' + project
  const deep = await call('open', { path: route })
  assert.equal(deep._meta['cocut/video'], project)
  assert.equal(deep.structuredContent.created, false)
  assert.equal((await call('open')).structuredContent.project, old)
  const [
    {
      panel,
      state: { p, stamp },
    },
    muted,
  ] = await Promise.all([openPanel(c, deep), openPanel(c, first)])
  assert.equal(muted.state.p.id, old)
  assert.equal(muted.state.p.frames, 30)
  assert.equal(muted.state.p.assets[0].audio, false)
  assert.equal(p.id, project)
  assert.equal(p.name, '合成练习')
  assert.equal(p.frames, 24)
  assert.equal(p.render, undefined)
  assert.equal(p.assets[0].audio, true)
  assert.equal(p.clips[0].gain, 1)
  assert.deepEqual(
    Array.from(p.tracks, (t) => t.id),
    ['v1']
  )
  assert.ok(!JSON.stringify(p).includes(folder))
  assert.equal((await read(project, 'media/' + stamp + '/' + p.assets[0].file + '/0')).mime, 'video/mp4')
  assert.ok(!(await readdir(join(dir(project), 'v1'))).includes('cut.mp4'))
  const region = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 }
  const [s, other] = await Promise.all([
    panel.api('action', { action: 'focus', project, revision: 1, frame: 6, region }),
    muted.panel.api('action', { action: 'focus', project: old, revision: 1, frame: 2 }),
  ])
  assert.equal(other.project, old)
  assert.equal((await panel.api('selection')).selectionId, s.selectionId)
  assert.equal((await muted.panel.api('selection')).selectionId, other.selectionId)
  const model = await connect(false)
  const selected = () =>
    model.callTool({ name: 'cocut_lab_selection', arguments: { project, selectionId: s.selectionId } })
  const response = await selected()
  const pick = data(response)
  assert.equal(response.content[1].mimeType, 'image/jpeg')
  const jpeg = await loadImage(Buffer.from(response.content[1].data, 'base64'))
  assert.deepEqual([jpeg.width, jpeg.height], [80, 48])
  assert.equal(pick.frame.region.origin, 'top-left')
  assert.equal(pick.videoResult.blender.path, blend)
  assert.equal(pick.videoResult.sourceStatus, 'online')
  assert.equal(pick.videoResult.blenderStatus, 'online')
  assert.equal(pick.items[0].videoResult.blender.start, 124)
  assert.equal(pick.items[0].videoResult.blender.endExclusive, 125)
  const ref = await c.readResource({ uri: 'cocut://projects/' + project + '/selection' })
  assert.equal(JSON.parse(ref.contents[0].text).selectionId, s.selectionId)
  assert.ok(!ref.contents[0].text.includes(folder))
  const edited = data(
    await model.callTool({
      name: 'cocut_lab_edit',
      arguments: {
        project,
        version: 1,
        selectionId: s.selectionId,
        edits: [{ id: 's0', values: { gain: 0.5 } }],
      },
    })
  )
  assert.equal(edited.version, 2)
  // The same frame reference follows the cut into the version it produced.
  const followed = data(await selected())
  assert.deepEqual([followed.version, followed.rebasedFrom], [2, 1])
  assert.deepEqual(followed.frame, pick.frame)
  assert.equal((await panel.api('state')).p.clips[1].gain, 0.5)
  assert.equal((await muted.panel.api('state')).p.version, 1)
  assert.equal((await panel.api('action', { action: 'undo', project, version: 2 })).version, 3)
  assert.equal((await panel.api('action', { action: 'redo', project, version: 3 })).version, 4)
  assert.equal((await call('video', { path })).structuredContent.version, 4)
  assert.equal((await call('video', { project })).structuredContent.version, 4)
  assert.equal((await call('open', { path: route })).structuredContent.version, 4)
  assert.equal((await panel.api('export', { project, version: 4 })).status, 'exporting')
  assert.equal(data(await call('export', { project: old, version: 1 })).status, 'exporting')
  const [a, b] = await Promise.all([exported(call, project), exported(call, old)])
  assert.notEqual(a, b)
  const exportedLink = (await call('link', { path: a })).structuredContent
  assert.equal(exportedLink.project, project)
  assert.equal(exportedLink.exportVersion, 4)
  assert.equal(exportedLink.launchUrl, launchUrl)
  const mapped = (await call('link', { path: a, blender })).structuredContent
  assert.equal(mapped.launchUrl, launchUrl)
  assert.equal(mapped.keptProjectSources, true)
  assert.equal(mapped.version, 4)
  assert.equal((await call('link', { path: b })).structuredContent.project, old)
  const actual = await inspect(a)
  assert.equal(actual.frames, 24)
  assert.equal(actual.audio, 'aac')
  assert.ok(Math.max(...(await sound(a, actual, () => {})).wave) > 10)
  assert.equal((await inspect(b)).audio, null)
  assert.equal((await inspect(b)).frames, 30)
  await writeFile(b, bytes)
  assert.notEqual((await call('link', { path: b })).structuredContent.project, old)
  assert.equal(await readFile(binding, 'utf8'), before)
  assert.deepEqual(await readFile(path), bytes)
})

test('并发打开复用草稿，重渲染创建新工程，原工程快照仍可离线编辑，不接受伪造路径或坏文件', async (t) => {
  const { folder, home, dir, call, video, read } = await fixture(t)
  const path = await video('scene.mp4', true)
  const invalid = join(folder, 'invalid.mp4')
  await writeFile(invalid, 'no media')
  for (const args of [
    { path: 'scene.mp4' },
    { path: 'https://example.test/movie.mp4' },
    { path: folder },
    { path: invalid },
    { path, blender: { path } },
    { path, blender: { path: join(folder, 'missing.blend') } },
    { path, blender: { path: '/unavailable.blend', fps: 0 } },
    { project: '../' },
  ])
    assert.equal((await call('video', args)).isError, true)
  for (const bad of [path, '/video/../' + path, '/video/00000000-0000-8000-8000-000000000000'])
    assert.equal((await call('open', { path: bad })).isError, true)
  const results = await Promise.all([call('video', { path }), call('video', { path })])
  const { project } = results[0].structuredContent
  assert.equal(results[1].structuredContent.project, project)
  assert.equal(results.filter((r) => r.structuredContent.created).length, 1)
  const snapshot = join(dirname(dirname(dir(project))), 'scene.mp4')
  assert.notEqual((await stat(path)).ino, (await stat(snapshot)).ino)
  const source = join(folder, 'scene.blend')
  await writeFile(source, 'BLENDER')
  const blender = { path: source }
  const linked = await call('video', { path, blender })
  assert.equal(linked.structuredContent.project, project)
  assert.equal(linked.structuredContent.blenderStatus, 'online')
  assert.equal((await call('video', { path, blender: { ...blender, fps: 40 } })).isError, true)
  assert.equal((await read(project, 'state')).p.videoResult.blender.fps, 24)
  await rm(source)
  assert.equal((await call('video', { project })).structuredContent.blenderStatus, 'offline')
  await video('scene.mp4', false)
  const next = (await call('video', { path })).structuredContent
  assert.notEqual(next.project, project)
  assert.equal(next.audio, false)
  assert.equal((await call('video', { project })).structuredContent.sourceStatus, 'changed')
  assert.equal((await call('video', { project })).structuredContent.audio, true)
  await rm(path)
  assert.equal((await call('video', { path })).isError, true)
  assert.equal((await call('video', { project })).structuredContent.audio, true)
  assert.equal((await call('video', { project })).structuredContent.sourceStatus, 'offline')
  assert.equal((await read(project, 'state')).p.assets[0].audio, true)
  await rm(snapshot)
  assert.equal((await call('video', { project })).isError, true)
  const fake = 'bbbbbbbb-0000-8000-8000-000000000000'
  await mkdir(join(home, 'video-results', fake))
  await symlink(dirname(dir(next.project)), dirname(dir(fake)), 'dir')
  await assert.rejects(read(fake, 'state'))
  await assert.rejects(read(next.project, 'media/' + project + '-v1/original.mp4/0'))
  await assert.rejects(read(next.project, 'media/' + next.project + '-v1/..%2Fproject.json/0'))
  await assert.rejects(readFile(join(home, 'studio-binding.json')), { code: 'ENOENT' })
})

test('浏览窗交付不触发 UI，双工程并发隔离，旧参数和伪造路径不会回落到默认绑定', async (t) => {
  const { c, home, dir, call, video, connect } = await fixture(t)
  const link = (await c.listTools()).tools.find((t) => t.name === 'cocut_lab_link')
  assert(!link._meta?.ui)
  const paths = await Promise.all([video('A.mp4', true), video('B.mp4', false)])
  const [a, b] = await Promise.all(paths.map((path) => call('link', { path })))
  const { project, launchUrl: url } = a.structuredContent
  const { project: other, launchUrl: alt } = b.structuredContent
  assert.notEqual(project, other)
  assert.equal(new URL(url).origin, new URL(alt).origin)
  const binding = join(home, 'studio-binding.json')
  await writeFile(binding, JSON.stringify({ directory: dir(other) }))
  assert.equal((await call('link')).structuredContent.launchUrl, alt)
  assert.equal((await call('link', { project })).structuredContent.launchUrl, url)
  assert.equal((await call('link', { project: 'dddddddd-0000-4000-8000-000000000000' })).isError, true)
  assert.equal((await call('link', { project, path: paths[1] })).isError, true)
  const again = await connect()
  const resumed = await again.callTool({ name: 'cocut_lab_link', arguments: { project } })
  assert.equal(resumed.structuredContent.launchUrl, url)
  const html = await fetch(url)
  assert.equal(html.status, 200)
  assert.match(await html.text(), /function createBrowser/)
  assert.equal(html.headers.get('referrer-policy'), 'no-referrer')
  const get = async (base, route) => (await fetch(base + route)).json()
  const [one, two] = await Promise.all([get(url, 'state'), get(alt, 'state')])
  assert.equal(one.p.id, project)
  assert.equal(two.p.id, other)
  const media = await fetch(url + 'stream/' + project + '/' + one.p.assets[0].file, {
    headers: { Range: 'bytes=0-23' },
  })
  assert.equal(media.status, 206)
  assert.equal((await media.arrayBuffer()).byteLength, 24)
  assert.equal((await fetch(url + 'stream/' + other + '/' + two.p.assets[0].file)).status, 404)
  assert.equal((await fetch(url.replace(project, other) + 'state')).status, 403)
  assert.equal((await fetch(url.split('/cocut/')[0] + '/')).status, 403)
  assert.equal((await fetch(url + 'state', { headers: { Origin: 'https://other.test' } })).status, 403)
  const focus = (id, allowed = true) =>
    fetch(url + 'focus', {
      method: 'POST',
      headers: allowed ? { 'X-Cocut': '1' } : {},
      body: JSON.stringify({ project: id, revision: 1, picks: { s0: null } }),
    })
  assert.equal((await focus(other)).status, 400)
  assert.equal((await focus(project, false)).status, 405)
  const selected = await (await focus(project)).json()
  assert.equal(
    data(await call('selection', { project, selectionId: selected.selectionId })).items[0].clip,
    's0'
  )
  assert.equal((await get(alt, 'selection')).selectionId, undefined)
  // Simulate a reboot of just the isolated test listener. Starting the
  // installed tool again should revive existing links without a new import.
  const info = async () => JSON.parse(await readFile(join(home, 'browser.json'), 'utf8'))
  const current = await info()
  const { pid } = current
  assert(Number.isSafeInteger(pid) && pid > 1)
  await save(join(home, 'browser.json'), { ...current, retiring: true })
  for (let i = 0; i < 125; i++) {
    if (!(await fetch(url + 'status').catch(() => null))) break
    await wait(20)
  }
  await connect()
  for (let i = 0; i < 100 && (await info()).pid === pid; i++) await wait(50)
  assert.notEqual((await info()).pid, pid)
  assert.equal((await get(url, 'state')).p.id, project)
  assert.equal((await get(alt, 'state')).p.id, other)
  await rm(dir(project), { recursive: true })
  assert.equal((await fetch(url)).status, 404)
  assert.equal((await fetch(url + 'state')).status, 400)
  assert.equal((await get(alt, 'state')).p.id, other)
})

test('升级浏览窗服务沿用原端口和密钥，旧会话及未知版本不会反复重启', async (t) => {
  const { home, call, video } = await fixture(t)
  const { project, launchUrl } = (await call('link', { path: await video('upgrade.mp4', false) }))
    .structuredContent
  const file = join(home, 'browser.json')
  const info = async () => JSON.parse(await readFile(file, 'utf8'))
  const old = await info()
  assert.equal(old.version, pkg.version)
  const reopen = async () => {
    const result = await call('link', { project })
    assert(!result.isError, result.content[0].text)
    assert.equal(result.structuredContent.launchUrl, launchUrl)
  }
  // Exercise a real handoff between detached listeners in this temporary home.
  await save(file, { ...old, version: '0.0.1' })
  await Promise.all([reopen(), reopen()])
  const current = await info()
  assert.notEqual(current.pid, old.pid)
  assert.equal(current.port, old.port)
  assert.equal(current.secret, old.secret)
  assert.equal(current.version, pkg.version)
  assert(!current.retiring)
  assert.equal((await (await fetch(launchUrl + 'state')).json()).p.id, project)
  for (const version of [pkg.version, '999.0.0', '0.0.x', '0.0.1-dev', undefined]) {
    await save(file, { ...current, version })
    await reopen()
    assert.equal((await info()).pid, current.pid)
  }
  // A listener that predates routes the page now needs is replaced once,
  // even though an in-place update left the version unchanged.
  const { api, ...legacy } = current
  assert.ok(api >= 2)
  await save(file, legacy)
  await reopen()
  const next = await info()
  assert.notEqual(next.pid, current.pid)
  assert.deepEqual([next.port, next.secret, next.api], [old.port, old.secret, api])
  await reopen()
  assert.equal((await info()).pid, next.pid)
})

test('普通 Studio 链接和工具在切换默认绑定后仍定位原目录，拒绝同编号副本', async (t) => {
  const { home, folder, dir, call, video } = await fixture(t)
  const path = await video('studio.mp4', true)
  const { project: imported } = (await call('link', { path })).structuredContent
  const project = '7E121023-ABCC-4778-8000-123456ABCDEF'
  const original = join(folder, 'original', '.cocut', project)
  const copy = join(folder, 'copy', '.cocut', project)
  await cp(dir(imported), original, { recursive: true })
  await link(join(dirname(dirname(dir(imported))), 'studio.mp4'), join(folder, 'original', 'studio.mp4'))
  await rm(join(original, 'video-result.json'))
  const bind = (directory) => writeFile(join(home, 'studio-binding.json'), JSON.stringify({ directory }))
  await bind(original)
  const linked = await call('link')
  assert(!linked.isError, linked.content[0].text)
  const { launchUrl } = linked.structuredContent
  const read = async () => (await fetch(launchUrl + 'state')).json()
  assert.equal((await read()).p.id, project)
  await bind(dir(imported))
  assert.equal((await read()).p.id, project)
  assert.equal((await call('link', { project })).structuredContent.launchUrl, launchUrl)
  assert.equal(data(await call('scene', { action: 'read', project })).project, project)
  assert.equal((await call('link')).structuredContent.project, imported)
  await cp(original, copy, { recursive: true })
  await link(join(dirname(dirname(dir(imported))), 'studio.mp4'), join(folder, 'copy', 'studio.mp4'))
  await bind(copy)
  assert.equal((await call('link')).isError, true)
  assert.equal((await fetch(launchUrl)).status, 404)
})

test('按片段读取真实帧，静音主轨支持独立 Blender 修改要求与可编辑前景', async (t) => {
  const { folder, call, video, read } = await fixture(t)
  const path = await video('test.mov', false)
  const file = join(folder, 'scene.blend')
  await writeFile(file, 'BLENDER')
  const { project } = (await call('link', { path })).structuredContent
  const params = { project, clip: 's0', version: 1 }
  const panel = {
    title: '镜头',
    fields: [],
    source: [{ label: '镜头焦距', current: '50 mm', choices: ['35 mm', '85 mm'] }],
  }
  const prepare = (extra = {}) => call('controls', { ...params, action: 'prepare', panel, ...extra })
  assert.equal((await prepare()).isError, true)
  await call('link', { path, blender: { path: file, frameStart: 41 } })
  const sample = await call('controls', { ...params, action: 'read', sampleFrame: 2 })
  assert.equal(sample.content[1].mimeType, 'image/jpeg')
  assert.equal(data(sample).blender.start, 41)
  assert.deepEqual(data(sample).keys, [])
  assert.equal((await call('controls', { ...params, action: 'read', sampleFrame: 30 })).isError, true)
  assert.equal((await prepare({ panel: { fields: [{ key: 'gain' }] } })).isError, true)
  assert.equal((await prepare({ version: 2 })).isError, true)
  assert.deepEqual(data(await prepare()).panel, panel)
  assert.equal((await prepare()).isError, true)
  const { p } = await read(project, 'state')
  assert.deepEqual(p.controls.s0, panel)
  assert.equal(p.version, 1)
  assert.equal((await read(project, 'selection')).selectionId, undefined)
  const code =
    "scene('画面标注',{clip:'s0',overlay:true},[text('Z',{id:'tag',edit:'镜头标注'})]); control('字号',{value:48,min:24,max:72,drive:['tag.size']})"
  data(await call('scene', { project, action: 'write', revision: 1, code }))
  const { panels } = data(await call('scene', { project, action: 'read' }))
  assert.equal(panels[0].mode, 'scene')
  assert.deepEqual(panels[0].source, ['镜头焦距'])
  assert.deepEqual(panels[0].texts, ['镜头标注'])
  assert.deepEqual(panels[0].controls, ['字号'])
})
