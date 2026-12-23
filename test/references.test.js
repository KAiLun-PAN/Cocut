import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, realpath, readFile, writeFile, rm, stat } from 'node:fs/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import {
  references,
  referenceKey,
  attachment,
  timeLabel,
  clock,
  searchRefs,
  maxRefs,
} from '../public/references.js'
import { desktopManifest, studioStatus, writeShortcut, pluginId } from '../lib/desktop.js'
import { captureReferences, currentReferences } from '../lib/draft.js'
import { studio } from '../lib/studio.js'
import { sample } from '../lib/options.js'
import pkg from '../package.json' with { type: 'json' }

test('the editor and mention search distinguish repeat placements and repeated subtitles', () => {
  const id = randomUUID(),
    asset = randomUUID()
  const state = {
    id,
    name: 'test.mp4',
    version: 3,
    revision: 0,
    analysis: { meta: { fps: 30, rate: '30/1' }, reel: { shots: [{ asset, pos: 100, count: 200 }] } },
    assets: [
      {
        id: asset,
        revision: 2,
        name: '上山.mp4',
        codeName: 'day.mjs',
        code: '/private/path',
        file: '/private/video',
        kind: 'video',
      },
    ],
  }
  const draft = {
    spans: [{ at: 0, from: 115, to: 205 }],
    layers: [
      { asset, id: 'one', track: 'v2', at: 4, from: 5, frames: 13, revision: 1 },
      { asset, id: 'two', track: 'v2', at: 32, from: 15, frames: 30, revision: 2 },
    ],
    captions: [
      { id: 3, start: 0.1, end: 0.6, text: '重复台词' },
      { id: 3, start: 1.1, end: 1.6, text: '重复台词' },
    ],
  }
  const list = references({ state, draft })
  assert.equal(new Set(list.map((m) => m.key)).size, 7)
  assert.equal(searchRefs(list, 'V1')[0].ref.from, 15)
  assert.equal(searchRefs(list, 'v２ DAY', 'clip/two')[0].ref.clip, 'two')
  assert.equal(searchRefs(list, '重复台词').length, 2)
  assert.equal(searchRefs(list, 'v2')[0].ref.mediaRevision, 1)
  assert.equal(searchRefs(list, '上山', 'clip/two', 1)[0].ref.at, 32)
  assert.equal(timeLabel(995, 30), '00:33.17')
  assert.equal(timeLabel(1800, 30), '01:00.00')
  assert.equal(clock(59.998), '01:00.00')
  const entry = attachment(list[3])
  assert.equal(JSON.parse(entry.text).cocut.codeName, 'day.mjs')
  assert.ok(entry._meta['openai/title'].includes('V2'))
  assert.ok(!JSON.stringify(list).includes('/private/'))
  assert.ok(references({ state, draft, dirty: true }).every((x) => x.ref.unsaved))
})

test('a draft pins bounded IDs and frame ranges, never an arbitrary client path or command', () => {
  const state = {
    id: randomUUID(),
    version: 2,
    revision: 1,
    analysis: { meta: { fps: 30, rate: '30/1' }, cues: [] },
    edit: { spans: [{ at: 0, from: 9, to: 41 }] },
    assets: [],
    name: 'take.mp4',
  }
  const ref = references({ state, draft: state.edit })[1].ref
  const job = { p: { version: 2 }, board: { revision: 1 } }
  const capture = (refs) => captureReferences(job, state, { version: 2, revision: 1, refs })
  assert.deepEqual(capture([{ ...ref, code: 'foo', name: 'untrusted', path: '/outside' }]).refs, [ref])
  assert.throws(() => capture([{ ...ref, project: randomUUID() }]))
  assert.throws(() => capture([{ ...ref, version: 1 }]))
  assert.throws(() => capture([{ ...ref, at: 2 }]))
  assert.throws(() => capture([{ ...ref, asset: randomUUID(), unsaved: true }]))
  assert.throws(() => capture([{ ...ref, track: undefined, unsaved: true }]))
  assert.throws(() => capture(Array(maxRefs + 1).fill(ref)))
  const pending = capture([{ ...ref, at: 2, unsaved: true }])
  job.chatContext = { ...pending, updated: Date.now() }
  assert.equal(currentReferences(job)[0].at, 2)
  job.board.revision++
  assert.deepEqual(currentReferences(job), [])
  job.board.revision--
  job.p.version++
  assert.deepEqual(currentReferences(job), [])
})

test(
  'registered stdio host and standalone browser share one live Studio, mentions and export lock',
  { timeout: 60000 },
  async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'cocut mentions-')))
    const dir = join(root, '.cocut')
    const app = await studio({
      root: dir,
      mediaRoot: root,
      producer: true,
      initial: { ...(await sample()), extras: true },
    })
    const job = app.active
    const client = new Client({ name: 'desktop', version: '1.0.0' })
    t.after(async () => {
      await client.close()
      app.close()
      await rm(root, { recursive: true, force: true, maxRetries: 4 })
    })
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [resolve('bin/cocut.js'), 'mcp', '--root', root, '--connect'],
    })
    await client.connect(transport)
    const tools = (await client.listTools()).tools
    const tool = tools.find((o) => o.name === 'swarm_studio')
    assert.deepEqual(tool._meta['openai/ui'].entrypoints, [{ type: 'global' }])
    const tab = tools.find((t) => t.name === 'swarm_panel')
    const viewer = tools.find((t) => t.name === 'swarm_project')
    assert.deepEqual(tab._meta['openai/ui'].entrypoints, [{ type: 'thread' }])
    assert.deepEqual(viewer._meta['openai/ui'].entrypoints, [{ type: 'file', extensions: ['.cocut'] }])
    assert.deepEqual(viewer.inputSchema.required, ['file'])
    assert.deepEqual(viewer._meta.ui.visibility, ['app'])
    assert.deepEqual(tab._meta.ui.visibility, ['app'])
    const search = client.getServerCapabilities().extensions['openai/mentions'].searchTool
    assert.equal(search, 'swarm_mentions')
    const call = (name, args = {}) => client.callTool({ name, arguments: args })
    const pick = async () => JSON.parse((await call('swarm_selection')).content[0].text)
    const searchFor = async (query) => (await call(search, { query })).structuredContent.items
    const page = await call('swarm_studio')
    assert.equal(page.structuredContent.project, job.id)
    assert.ok(!JSON.stringify(page.content).includes(app.url))
    const ui = (await client.readResource({ uri: tool._meta.ui.resourceUri })).contents[0]
    assert.equal(ui.mimeType, 'text/html;profile=mcp-app')
    assert.deepEqual(ui._meta.ui.csp.frameDomains, [new URL(app.url).origin])
    assert.equal(ui._meta['openai/ui'].preferredDisplayMode, 'fullscreen')
    for (const oldUri of [
      'ui://cocut/studio-0.12.0.html',
      'ui://cocut/studio-0.15.0.html',
      'ui://cocut/studio-0.15.1.html',
      'ui://cocut/studio-0.16.0.html',
      'ui://cocut/studio-0.17.0.html',
      'ui://cocut/studio-0.17.1.html',
      'ui://cocut/studio-0.17.2.html',
    ]) {
      const cached = (await client.readResource({ uri: oldUri })).contents[0]
      assert.deepEqual(cached, { ...ui, uri: oldUri })
    }
    await assert.rejects(client.readResource({ uri: 'ui://cocut/studio-999.0.0.html' }))
    await assert.rejects(client.readResource({ uri: 'ui://cocut/studio-unknown.html' }))
    const listedApps = (await client.listResources()).resources.filter((r) => r.uri.startsWith('ui://'))
    assert.deepEqual(
      listedApps.map((app) => app.uri),
      [ui.uri]
    )
    const get = (url, init) => fetch(new URL(url, app.url), init)
    const post = (route, payload, headers = {}) =>
      get(route + '?id=' + job.id, {
        method: 'POST',
        headers: { 'X-Cocut': '1', ...headers },
        body: JSON.stringify(payload),
      })
    const home = await get('')
    assert.match(home.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/)
    const html = await home.text()
    assert.match(html, /<body class="properties">/)
    assert.ok(!html.includes('复制给 Codex'))
    for (const module of ['composer', 'motion', 'mark', 'gestures', 'stage']) {
      const asset = await get(module + '.js')
      assert.equal(asset.status, 200)
      assert.match(asset.headers.get('Content-Type'), /^text\/javascript/)
      await asset.text()
    }
    const icon = await get('cocut.svg')
    assert.equal(icon.headers.get('Content-Type'), 'image/svg+xml')
    const info = client.getServerVersion()
    assert.equal(info.title, '可剪 CoCut')
    assert.equal(
      info.icons[0].src,
      'data:image/svg+xml;base64,' + Buffer.from(await icon.text()).toString('base64')
    )
    assert.equal((await get('references.js')).status, 200)
    const frame = page._meta['cocut/frame']
    assert.equal((await get(frame)).status, 404)
    assert.equal((await get(frame, { headers: { 'Sec-Fetch-Dest': 'iframe' } })).status, 200)
    assert.equal(
      (await get(frame, { headers: { 'Sec-Fetch-Dest': 'iframe', Origin: 'https://example.org' } })).status,
      403
    )
    const { key } = JSON.parse(await readFile(join(dir, 'studio.json')))
    assert.ok(!JSON.stringify(page).includes(key))
    const frameHeader = { 'X-Cocut-Frame': new URL(frame).pathname.split('/').at(-1) }
    assert.ok((await (await get('state', { headers: frameHeader })).json()).desktop)
    assert.ok(!(await (await get('state', { headers: { 'X-Cocut-Frame': 'invalid' } })).json()).desktop)
    const { panelActivity, ...baseStatus } = await studioStatus(root)
    assert.ok(Date.parse(panelActivity.requestedAt))
    assert.ok(Date.parse(panelActivity.servedAt))
    assert.deepEqual(baseStatus, {
      studio: true,
      studioVersion: pkg.version,
      lastConnection: null,
    })
    assert.ok(ui.text.includes("appInfo: { name: 'cocut', version: '" + pkg.version + "' }"))
    const flags = { context: true, draft: false, fullscreen: true }
    assert.ok(!(await post('desktop-ready', flags)).ok)
    assert.ok(!(await post('desktop-ready', { ...flags, note: 'ignored' }, frameHeader)).ok)
    const { connectionId } = await (await post('desktop-ready', flags, frameHeader)).json()
    assert.ok(connectionId)
    const { lastConnection } = await studioStatus(root)
    assert.ok(Date.parse(lastConnection.at))
    assert.deepEqual(lastConnection, { at: lastConnection.at, ...flags })
    const accepted = { connectionId, kind: 'selection', count: 2 }
    const sendReceipt = (data) => post('desktop-accepted', data, frameHeader)
    assert.ok(!(await post('desktop-accepted', accepted)).ok)
    for (const bad of [
      { note: 'ignored' },
      { count: 0 },
      { count: maxRefs + 1 },
      { count: 1.5 },
      { kind: 'draft' },
      { connectionId: randomUUID() },
    ])
      assert.ok(!(await sendReceipt({ ...accepted, ...bad })).ok)
    assert.ok((await sendReceipt(accepted)).ok)
    const updated = (await studioStatus(root)).lastConnection
    assert.deepEqual(updated, {
      ...lastConnection,
      lastSelection: { at: updated.lastSelection.at, count: 2 },
    })
    const next = await (await post('desktop-ready', { ...flags, draft: true }, frameHeader)).json()
    assert.ok(!(await sendReceipt(accepted)).ok)
    assert.ok((await sendReceipt({ connectionId: next.connectionId, kind: 'draft', count: 0 })).ok)
    const latest = (await studioStatus(root)).lastConnection
    assert.equal(latest.lastDraft.count, 0)
    assert.equal(latest.lastSelection, undefined)
    assert.ok(!JSON.stringify(latest).includes(next.connectionId))
    assert.ok(!(await post('desktop-status', {})).ok)
    assert.equal((await post('desktop-take', { token: 'invalid' })).status, 403)
    assert.ok(!(await post('mcp', {})).ok)
    assert.ok(!(await post('mcp', {}, { 'X-Cocut-Producer': key, Origin: new URL(app.url).origin })).ok)
    await job.done
    assert.equal(job.status, 'ready', job.error)
    const panel = new Client({ name: 'cocut-app', version: '1.0.0' })
    const path = await writeShortcut(root, root)
    assert.equal(await writeShortcut(root, root, job.id), path)
    assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { cocut: 1, project: job.id })
    await assert.rejects(writeShortcut(root, root, randomUUID()), /Open this project/)
    await writeFile(path, 'original')
    await assert.rejects(writeShortcut(root, root))
    assert.equal(await readFile(path, 'utf8'), 'original')
    t.after(() => panel.close())
    const server = desktopManifest(root, true)['plugins/cocut/mcp.json'].mcpServers['cocut-studio']
    const [bridge, ...args] = server.args
    await panel.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve('lib', bridge.split('/').at(-1)), ...args],
      })
    )
    assert.deepEqual((await panel.listTools()).tools.map((x) => x.name).sort(), [
      'swarm_mentions',
      'swarm_panel',
      'swarm_project',
      'swarm_studio',
    ])
    assert.equal(
      (await panel.callTool({ name: 'swarm_studio', arguments: {} })).structuredContent.project,
      job.id
    )
    assert.equal((await panel.readResource({ uri: tool._meta.ui.resourceUri })).contents[0].text, ui.text)
    {
      const file = { name: '项目.cocut', resourceUri: 'host-resource://opaque' }
      assert.equal(
        (await panel.callTool({ name: 'swarm_panel', arguments: {} })).structuredContent.project,
        job.id
      )
      assert.equal((await studioStatus(root)).lastViewer.type, 'thread')
      const shortcut = await panel.callTool({ name: 'swarm_project', arguments: { file } })
      assert.equal(shortcut._meta['cocut/file'], true)
      assert.equal(shortcut._meta['cocut/frame'], app.frame)
      assert(!JSON.stringify(shortcut).includes(file.resourceUri))
      assert(!JSON.stringify(shortcut).includes(job.id))
      assert.ok(Date.parse((await studioStatus(root)).lastViewer.requestedAt))
      const { panelActivity: log } = await studioStatus(root)
      assert.deepEqual(Object.keys(log).sort(), ['bridgeAt', 'launchAt', 'requestedAt', 'servedAt'])
      assert.ok(Object.values(log).every((v) => new Date(v).toISOString() === v))
      for (const args of [
        { file, project: job.id },
        { file, follow: true },
        { file: { ...file, name: '../x.cocut' } },
        { file: { ...file, name: 'test.mp4' } },
        { file: { ...file, resourceUri: '   ' } },
      ])
        assert.ok((await call('swarm_project', args)).isError)
    }
    assert.equal((await get('wordmark.svg')).status, 200)
    const state = await (await get('state')).json()
    assert.equal(state.desktop, undefined)
    assert.equal((await post('desktop-open', {})).ok, false)
    const rows = references({ state, draft: state.edit })
    const intro = rows.find((x) => x.ref.clip === 'intro').ref
    const sound = rows.find((x) => x.ref.clip === 'bell').ref
    const selection = {
      asset: intro.asset,
      track: intro.track,
      at: intro.at,
      clip: intro.clip,
      frames: intro.frames,
      from: intro.from,
    }
    const input = { version: 1, revision: 0, refs: [sound, intro] }
    // Mimic just the local installation files. CI never needs a Codex login.
    const before = process.env.COCUT_HOME
    process.env.COCUT_HOME = join(root, 'config')
    t.after(() => {
      if (before == null) delete process.env.COCUT_HOME
      else process.env.COCUT_HOME = before
    })
    const catalog = join(process.env.COCUT_HOME, 'desktop')
    const directory = join(catalog, 'plugins', 'cocut')
    await mkdir(directory, { recursive: true })
    await writeFile(
      join(directory, 'mcp.json'),
      JSON.stringify(desktopManifest(root, true)['plugins/cocut/mcp.json'])
    )
    await writeFile(
      join(catalog, 'studio-binding.json'),
      JSON.stringify({ root, pluginId, installed: true, directory })
    )
    const note = 'A local unsent test request'
    const { url } = await (await post('desktop-open', { ...input, note })).json()
    assert.equal((await (await get('state')).json()).desktop, true)
    const token = new URL(url).searchParams.get('path').split('/').at(-1)
    assert.equal((await post('desktop-take', { token })).status, 403)
    assert.deepEqual(await (await post('desktop-take', { token }, frameHeader)).json(), {
      project: job.id,
      ...input,
      note,
    })
    assert.equal((await post('desktop-take', { token }, frameHeader)).ok, false)
    assert.ok(!(await (await get('state')).text()).includes(note))
    const sibling = app.start(app.register(await sample()), false)
    await sibling.done
    assert.equal(app.active.id, sibling.id)
    const saved = await post('references', { selection, ...input, pinCount: 1 })
    assert.ok(saved.ok, await saved.text())
    assert.equal(app.active.id, sibling.id)
    assert.equal((await call('swarm_studio')).structuredContent.project, job.id)
    const live = await pick()
    const reload = async () => (await (await get('state?id=' + job.id)).json()).references
    assert.deepEqual(await reload(), [sound, intro])
    const pins = async () => (await (await get('state?id=' + job.id)).json()).referencePins
    assert.deepEqual(await pins(), [referenceKey(sound)])
    assert.ok(!(await post('references', { ...input, pinCount: 3 })).ok)
    assert.deepEqual(await pins(), [referenceKey(sound)])
    assert.equal(live.selected.item.codeName, 'dawn.mjs')
    assert.deepEqual(live.references, [sound, intro])
    const [links, other] = await Promise.all([searchFor('晨光'), searchFor('钟声')])
    assert.equal(links[0].type, 'resource_link')
    assert.equal(links.length, 2)
    assert.equal(other.length, 2)
    assert.ok(!JSON.stringify(links).includes(app.url))
    const ref = JSON.parse((await client.readResource({ uri: links[0].uri })).contents[0].text)
    assert.deepEqual(ref, intro)
    assert.equal(referenceKey(ref), 'clip/intro')
    const response = await post('codex-draft', input)
    assert.equal(response.status, 200)
    const draft = await response.json()
    assert.equal(draft.directory, job.dir)
    const file = join(job.dir, draft.prompt.match(/cocut-ref-[0-9a-f]{16}\.json/)[0])
    const snapshot = JSON.parse(await readFile(file, 'utf8'))
    assert.deepEqual(snapshot.refs, [sound, intro])
    if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o077, 0)
    assert.ok(!JSON.stringify(snapshot).includes(root))
    assert.ok(!(await post('codex-draft', { ...input, version: 0 })).ok)
    assert.ok(!(await post('codex-draft', { ...input, prompt: 'private' })).ok)
    assert.ok((await post('references', { ...input, refs: [intro] })).ok)
    assert.deepEqual((await pick()).references, [intro])
    assert.deepEqual(await pins(), [])
    assert.ok((await post('references', { ...input, refs: [] })).ok)
    assert.deepEqual((await pick()).references, [])
    assert.deepEqual(await reload(), [])
    const unsafe = await call('swarm_propose', {
      project: job.id,
      baseVersion: 1,
      patch: { role: 'sound', pace: 'tight' },
    })
    assert.ok(unsafe.isError)
    assert.match(unsafe.content[0].text, /素材超出成片范围/)
    const change = await call('swarm_propose', {
      project: job.id,
      baseVersion: 1,
      patch: { role: 'captions', changes: [{ id: 1, text: '天亮之前，山是什么颜色？' }] },
    })
    assert.ok(!change.isError, change.content[0].text)
    await assert.rejects(() => client.readResource({ uri: links[0].uri }))
    assert.ok(!(await post('references', input)).ok)
    const adjust = (role, fields, extra) =>
      call('swarm_propose', {
        project: job.id,
        baseVersion: 1,
        patch: { role, adjust: [fields] },
        ...extra,
      })
    const current = async () => (await get('state?id=' + job.id)).json()
    const time = async () => {
      const { draft, edit } = await current()
      const clips = (draft || edit).layers
      assert.equal(clips.length, 3)
      return [clips.find((x) => x.id === 'intro').frames, clips.find((x) => x.id === 'bell').at]
    }
    const step = (direction, revision) => post('proposal-history', { version: 1, revision, direction })
    assert((await adjust('picture', { id: 'intro', from: 1000 })).isError)
    assert((await adjust('music', { id: 'bell', at: 66 }, { replaceRevision: 0 })).isError)
    assert.equal((await current()).revision, 1)
    const proposals = await Promise.all([
      adjust('picture', { id: 'intro', frames: 60 }),
      adjust('music', { id: 'bell', at: 48 }),
    ])
    assert.ok(proposals.every((x) => !x.isError))
    assert.deepEqual(await time(), [60, 48])
    assert.equal((await pick()).selected.frames, 60)
    assert.deepEqual((await pick()).references, [])
    assert.equal(JSON.parse(await readFile(join(dir, 'selection.json'))).selected.frames, 60)
    assert.equal((await step('undo', 1)).status, 409)
    assert.equal((await step('undo', 3)).status, 200)
    const undone = await time()
    assert.ok(
      (undone[0] === 60 && undone[1] === sound.at) || (undone[0] === intro.frames && undone[1] === 48)
    )
    assert.equal((await step('undo', 4)).status, 200)
    assert.deepEqual(await time(), [intro.frames, sound.at])
    assert.equal((await pick()).selected.frames, intro.frames)
    assert.equal((await step('undo', 5)).status, 200)
    assert.deepEqual((await current()).pending, [])
    assert.equal((await step('undo', 6)).status, 400)
    assert.equal((await step('redo', 6)).status, 200)
    assert.equal((await step('redo', 7)).status, 200)
    assert.equal((await step('redo', 8)).status, 200)
    assert.deepEqual(await time(), [60, 48])
    assert.equal((await step('undo', 9)).status, 200)
    assert.ok(!(await adjust('music', { id: 'bell', at: 33 }, { replaceRevision: 10 })).isError)
    assert.equal((await current()).proposalRedo, false)
    assert.equal((await step('redo', 11)).status, 400)
    assert.equal((await time())[1], 33)
    assert.equal((await current()).revision, 11)
    await client.close()
    assert.equal((await (await get('state?id=' + job.id)).json()).version, 1)
  }
)

test('a subframe subtitle uses its actual time in the label and a frame key for edits', () => {
  const state = { id: 'demo', name: 'local', analysis: { meta: { rate: '24/1', fps: 24 } } }
  const draft = { captions: [{ id: 1, start: 0.65, end: 3.1, text: 'Hello' }] }
  const row = references({ state, draft }).find((x) => x.ref.cue === 1)
  assert.equal(row.title, '字幕 1  00:00.65')
  assert.equal(row.key, 'caption/1-16')
  assert.equal(row.ref.at, 16)
  assert.equal(searchRefs([row], '00:00.65').length, 1)
})
