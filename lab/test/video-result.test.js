import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, readdir, readFile, writeFile, rm, stat, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { runInNewContext, Script } from 'node:vm'
import { setTimeout as wait } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { loadImage } from '@napi-rs/canvas'
import { encode, inspect, sound } from '../../lib/media.js'
import { createNative } from '../native.js'
import { references } from '../web/references.js'

async function fixture(t) {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'cocut-video-result-')))
  const home = join(folder, 'local')
  const clients = []
  t.after(async () => {
    await Promise.all(clients.map((c) => c.close()))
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
  const uri = tools.find((tool) => tool.name === 'cocut_lab_video')._meta.ui.resourceUri
  assert.equal(uri, open._meta.ui.resourceUri)
  const html = (await c.readResource({ uri })).contents[0]
  assert.equal(html._meta['openai/ui'].preferredDisplayMode, 'fullscreen')
  for (const version of ['090', '091', '092']) {
    const oldUri = 'ui://cocut-lab/result-' + version + '.html'
    assert.deepEqual((await c.readResource({ uri: oldUri })).contents[0], { ...html, uri: oldUri })
  }
  await assert.rejects(c.readResource({ uri: 'ui://cocut-lab/result-unknown.html' }))
  assert.match(html.text, /crewOverlay/)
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
  assert.ok(result.content[0].text.includes('](' + launchUrl + ')'))
  assert.ok(!JSON.stringify(result).includes(folder))
  const route = new URL(launchUrl).searchParams.get('path')
  assert.equal(route, '/video/' + project)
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
  assert.equal((await selected()).isError, true)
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
  const actual = await inspect(a)
  assert.equal(actual.frames, 24)
  assert.equal(actual.audio, 'aac')
  assert.ok(Math.max(...(await sound(a, actual, () => {})).wave) > 10)
  assert.equal((await inspect(b)).audio, null)
  assert.equal((await inspect(b)).frames, 30)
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
