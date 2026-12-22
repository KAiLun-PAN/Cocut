import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { setImmediate } from 'node:timers/promises'
import { runInNewContext } from 'node:vm'
import { attachment } from '../public/references.js'

const html = await readFile(new URL('../lib/studio-app.html', import.meta.url), 'utf8')
const src = html.match(/<script>([\s\S]+?)<\/script>/)[1]
const content = ['intro', 'end'].map((clip) =>
  attachment({ ref: { clip, asset: 'main' }, title: clip, detail: 'Test' })
)

// Run the shipped MCP App under a tiny JSON-RPC host. Never open a real user's chat.
async function harness({
  messaging = true,
  decline = false,
  hostContext,
  mirror,
  fallback,
  file,
  individual,
  pictures,
} = {}) {
  const requests = [],
    events = [],
    accepted = [],
    editor = {
      close() {},
      postMessage: (m) => (m.type === 'accepted' ? accepted : events).push(structuredClone(m)),
    }
  const origin = 'https://chat.example'
  let receive, resize, editorSrc
  const style = {}
  const controls = new Map()
  let tick, timeout
  const control = (id) => {
    if (!controls.has(id))
      controls.set(id, {
        rows: [],
        setAttribute() {},
        append(n) {
          this.rows.push(n)
        },
        replaceChildren() {
          this.rows = []
        },
      })
    return controls.get(id)
  }
  function incoming(data, source = parent) {
    receive({ data: { jsonrpc: '2.0', ...data }, origin, source })
  }
  const parent = {
    postMessage(message) {
      const { id, method } = message
      requests.push(structuredClone(message))
      if (id === undefined) return
      const hostCapabilities = {
        ...(mirror || file ? { serverResources: {} } : {}),
        ...(file?.resume && !file.readOnly ? { serverTools: {} } : {}),
        experimental: {
          ...(messaging ? { 'openai/message': {} } : {}),
          ...(file && !file.denied ? { 'openai/resource': {} } : {}),
          ...(individual ? { 'openai/modelContext': {} } : {}),
        },
        updateModelContext: { text: {} },
      }
      const result =
        method === 'ui/initialize'
          ? { hostCapabilities, hostContext }
          : method === 'resources/read'
            ? {
                contents: message.params.uri.endsWith('/images')
                  ? pictures.map(({ capture, data }) => ({
                      uri: message.params.uri + '/' + capture,
                      mimeType: 'image/jpeg',
                      blob: data,
                    }))
                  : [
                      {
                        uri: message.params.uri,
                        ...(file && message.params.uri === file.resourceUri
                          ? file.document
                          : { text: JSON.stringify(file?.selection || mirror) }),
                      },
                    ],
              }
            : method === 'ui/update-model-context'
              ? { _meta: { 'openai/modelContext': { updateId: 'context-' + id } } }
              : method === 'tools/call' && file?.resumeError
                ? { isError: true }
                : {}
      queueMicrotask(() =>
        incoming(
          method === 'ui/message' && decline
            ? { id, error: { code: -32602, message: 'Unsupported' } }
            : { id, result }
        )
      )
    },
  }
  const window = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener(name, callback) {
      if (name === 'message') receive = callback
      if (name === 'resize') resize = callback
    },
  }
  runInNewContext(src, {
    window,
    document: {
      documentElement: {
        style: {
          setProperty: (k, v) => {
            style[k] = v
          },
        },
      },
      getElementById: control,
      createElement: () => ({ contentWindow: { postMessage() {} }, remove() {} }),
      body: {
        append(frame) {
          editorSrc = frame.src
          frame.onload()
        },
      },
    },
    parent,
    URL,
    atob,
    MessageChannel: class {
      port1 = editor
      port2 = {}
    },
    setTimeout(callback, ms) {
      if (ms === 1400) tick = callback
      if (ms === 4000) timeout = callback
    },
    clearTimeout() {},
  })
  await setImmediate()
  assert.equal(requests[1].method, 'ui/notifications/initialized')
  const url = 'http://127.0.0.1:4567/' + 'a'.repeat(36) + '/'
  const launch = {
    method: 'ui/notifications/tool-result',
    params: {
      _meta: {
        'cocut/frame': url + 'embed-' + '1'.repeat(36) + '.html',
        'cocut/studio': url,
        ...(mirror
          ? {
              'cocut/follow': !fallback,
              'cocut/frame': url + 'embed-' + '1'.repeat(36) + '.html?project=' + mirror.project,
            }
          : {}),
      },
    },
  }
  incoming(launch, {})
  assert.equal(editor.onmessage, undefined)
  if (file) {
    launch.params._meta['cocut/file'] = true
    if (file.resume) launch.params._meta['cocut/resume'] = true
    incoming({
      method: 'ui/notifications/tool-input',
      params: { arguments: { file: { name: 'test.cocut', resourceUri: file.resourceUri } } },
    })
    incoming(launch)
    await setImmediate()
    return { editorSrc, requests, control, editor, events }
  }
  incoming(launch)
  if (mirror) return { control, requests, incoming, step: () => tick(), editor, events, timeout, launch }
  const act = async (type, items = content, note, images) => {
    editor.onmessage({ data: { type, content: items, note, images } })
    await setImmediate()
  }
  await act('ready')
  assert.equal(events[0].pin, messaging)
  return { requests, accepted, events, act, incoming, style, resize, window, editorSrc }
}

test('a desktop shortcut reads only the opened file and the specified live project', async () => {
  const project = '01234567-89ab-4def-b012-3456789abcde'
  const selectionId = '11234567-89ab-4def-b012-3456789abcde'
  const resourceUri = 'host-resource://local-handle'
  const text = JSON.stringify({ cocut: 1, project })
  const selection = { project, live: true, selectionId, references: [{ asset: 'main', project }] }
  const file = { resourceUri, document: { text }, selection }
  for (const document of [{ text }, { blob: Buffer.from(text).toString('base64') }]) {
    const { requests, editorSrc } = await harness({ file: { ...file, document } })
    const reads = requests.filter((r) => r.method === 'resources/read').map((r) => r.params)
    assert.deepEqual(reads, [
      { uri: resourceUri, _meta: { 'openai/resource': { representation: 'text' } } },
      { uri: 'cocut://projects/' + project + '/selection' },
    ])
    const url = new URL(editorSrc)
    assert.deepEqual(Object.fromEntries(url.searchParams), { project, pair: selectionId })
    assert(!url.href.includes(resourceUri))
    assert(!requests.some((r) => r.method === 'tools/call'))
    assert(!requests.some((r) => r.method === 'ui/message'))
  }
  const dirty = await harness({
    file: { ...file, selection: { ...selection, references: [{ unsaved: true, project }] } },
  })
  assert(!new URL(dirty.editorSrc).searchParams.has('pair'))
  for (const edit of [
    { denied: true },
    { document: { text: 'invalid' } },
    { document: { text: '{"cocut":1,"project":"../other"}' } },
    { selection: { project: 'other' } },
  ]) {
    const { editorSrc, control } = await harness({ file: { ...file, ...edit } })
    assert.equal(editorSrc, undefined)
    assert.match(control('info').textContent, /无法打开/)
  }
})

test('cold file launch resumes the validated project through a capable host only', async () => {
  const project = '01234567-89ab-4def-b012-3456789abcde'
  const file = {
    resourceUri: 'host-resource://local-handle',
    resume: true,
    document: { text: JSON.stringify({ cocut: 1, project }) },
    selection: { project, live: false, references: [] },
  }
  const { requests, editorSrc } = await harness({ file })
  assert.equal(new URL(editorSrc).searchParams.get('project'), project)
  assert.deepEqual(
    requests.filter((r) => r.method === 'tools/call').map((r) => r.params),
    [{ name: 'swarm_resume', arguments: { project } }]
  )
  const failed = await harness({ file: { ...file, resumeError: true } })
  assert.equal(failed.editorSrc, undefined)
  assert.equal(failed.requests.at(-1).method, 'tools/call')
  for (const overrides of [
    { readOnly: true },
    { denied: true },
    { document: { text: JSON.stringify({ cocut: 1, project, path: '/other' }) } },
    { document: { text: JSON.stringify({ cocut: 1, project: '../other' }) } },
  ]) {
    const attempt = await harness({ file: { ...file, ...overrides } })
    assert(!attempt.requests.some((r) => r.method === 'tools/call'))
  }
})

test('embedded selection is removable and pinning requests only the unsent active draft', async () => {
  const { act, incoming, requests, events, accepted } = await harness()
  await act('context')
  assert.equal(requests.at(-1).method, 'ui/update-model-context')
  assert.ok(!requests.some((x) => x.method === 'ui/message'))
  const one = content.slice(1)
  incoming({
    method: 'ui/notifications/host-context-changed',
    params: { 'openai/modelContext': { content: one } },
  })
  assert.deepEqual(events.at(-1), {
    type: 'removed',
    keys: ['clip/end'],
    previous: content.map((x) => x.text),
  })
  await act('pin', one)
  assert.deepEqual(requests.at(-2).params.content, [])
  const message = requests.at(-1)
  assert.equal(message.method, 'ui/message')
  assert.deepEqual(message.params._meta['openai/message'], { target: 'active', send: false })
  assert.deepEqual(message.params.content, one)
  assert.deepEqual(events.at(-1), { type: 'pinned' })
  assert.deepEqual(accepted, [
    { type: 'accepted', kind: 'selection', count: 2 },
    { type: 'accepted', kind: 'draft', count: 1 },
  ])
})

test('a host without explicit draft capability receives no message, even on pin', async () => {
  const { act, requests, events } = await harness({ messaging: false })
  await act('context')
  await act('pin')
  assert.ok(!requests.some((x) => x.method === 'ui/message'))
  assert.equal(events.at(-1).type, 'error')
})

test('malformed content is ignored and a rejected draft is never retried or reported as accepted', async () => {
  const { act, requests, events, accepted } = await harness({ decline: true })
  await act('pin', [{ type: 'text', text: 'do not send' }])
  await act('pin', Array(9).fill(content[0]))
  assert.ok(!requests.some((x) => x.method === 'ui/message'))
  await act('pin')
  assert.equal(requests.filter((x) => x.method === 'ui/message').length, 1)
  assert.equal(events.at(-1).type, 'error')
  assert.ok(!events.some((x) => x.type === 'pinned'))
  assert.deepEqual(accepted, [])
})

test('fullscreen host keeps the timeline clear as its native composer moves or collapses', async () => {
  const slot = 'openai/occludingRects'
  const composer = { x: 120, y: 520, width: 640, height: 96 }
  const { incoming, style, window, resize, events, act } = await harness({
    hostContext: { [slot]: [composer] },
  })
  const gap = () => style['--composer-gap']
  assert.equal(gap(), '208px')
  await act('context')
  const change = (params) => incoming({ method: 'ui/notifications/host-context-changed', params })
  change({ theme: 'dark' })
  assert.equal(gap(), '208px')
  window.innerHeight = 780
  resize()
  assert.equal(gap(), '268px')
  change({
    [slot]: [
      { ...composer, y: 660 },
      { ...composer, x: 1500 },
      { ...composer, y: 20 },
      null,
      { x: 0, y: 0 },
    ],
  })
  assert.equal(gap(), '128px')
  assert.equal(events.length, 1)
  change({ [slot]: [], 'openai/modelContext': { content: content.slice(0, 1) } })
  assert.equal(gap(), '0px')
  assert.deepEqual(events.at(-1), {
    type: 'removed',
    keys: ['clip/intro'],
    previous: content.map((x) => x.text),
  })
  assert.equal((await harness()).style['--composer-gap'], undefined)
})

test('a deep link passes only a single use handle to the matching frame and never sends a message', async () => {
  const project = '01234567-89ab-4def-b012-3456789abcde',
    token = 'd'.repeat(36)
  const hostContext = {
    displayMode: 'fullscreen',
    'openai/deepLink': { url: '/open/' + project + '/' + token },
  }
  const { events, editorSrc, incoming, act, requests } = await harness({ hostContext })
  assert.deepEqual(events[0], {
    type: 'capabilities',
    pin: true,
    context: true,
    fullscreen: true,
    presentation: false,
  })
  const src = new URL(editorSrc)
  assert.equal(src.searchParams.get('project'), project)
  assert.ok(!src.href.includes(token))
  assert.deepEqual(events.at(-1), { type: 'handoff', project, token })
  const update = (url) =>
    incoming({ method: 'ui/notifications/host-context-changed', params: { 'openai/deepLink': { url } } })
  update(hostContext['openai/deepLink'].url)
  update('https://example.org/?payload=' + token)
  assert.equal(events.length, 2)
  const second = 'e'.repeat(36)
  update('/open/' + project + '/' + second)
  assert.deepEqual(events[2], { type: 'handoff', project, token: second })
  update('/open/' + project.replace('0123', 'aaaa') + '/' + '9'.repeat(36))
  assert.equal(events.at(-1).type, 'error')
  const sent = () => requests.filter((x) => x.method === 'ui/message')
  assert.equal(sent().length, 0)
  await act('pin', content, '把结尾剪短')
  assert.deepEqual(sent()[0].params.content, [...content, { type: 'text', text: '把结尾剪短' }])
  await act('pin', [], '只写文字')
  await act('pin', [], 'a'.repeat(2001))
  assert.equal(sent().length, 2)
  assert.ok(sent().every((x) => x.params._meta['openai/message'].send === false))
})

test('a remount honors host attachments and late context echoes cannot erase a newer group', async () => {
  const slot = 'openai/modelContext'
  const { act, requests, events, incoming } = await harness({
    hostContext: { [slot]: { content: content.slice(1), updateId: 'old' } },
  })
  assert.deepEqual(events[1], { type: 'restore', refs: [{ clip: 'end', asset: 'main' }] })
  const change = (context) =>
    incoming({ method: 'ui/notifications/host-context-changed', params: { [slot]: context } })
  await act('context', content.slice(0, 1))
  const first = 'context-' + requests.at(-1).id
  await act('context')
  change({ content: content.slice(1), updateId: 'old' })
  change({ content: content.slice(0, 1), updateId: first })
  change({
    content: [attachment({ ref: { clip: 'intro', asset: 'main', version: 9 } })],
    updateId: 'foreign',
  })
  change({ content: 'invalid', updateId: 'bad' })
  assert.equal(events.length, 2)
  change({ content: content.slice(0, 1), updateId: 'by-user' })
  assert.deepEqual(events[2].keys, ['clip/intro'])
  change(null)
  assert.deepEqual(events[3].keys, [])
  assert.equal(requests.filter((x) => x.method === 'ui/message').length, 0)
})

test('a resource-only panel mirrors one exact project with one removable chip and stops on dismissal', async () => {
  const project = 'fe3f872c-36ba-453c-a2ea-60dbf56f4b4d'
  const mirror = {
    project,
    selectionId: 'ff693c3b-b8b2-4d3a-996a-c861b44f92fd',
    live: true,
    references: [
      {
        asset: 'main',
        track: 'v1',
        clip: 's0',
        at: 12,
        frames: 64,
        name: 'PRIVATE.mp4',
        version: 1,
        revision: 0,
      },
    ],
  }
  const { control, requests, incoming, step } = await harness({ mirror })
  const updates = () => requests.filter((m) => m.method === 'ui/update-model-context')
  const follow = control('follow')
  assert.equal(follow.hidden, false)
  assert.equal(updates().length, 0)
  await follow.onclick()
  assert.equal(
    requests.find((r) => r.method === 'resources/read').params.uri,
    'cocut://projects/' + project + '/selection'
  )
  assert.equal(updates().length, 1)
  assert.match(control('info').textContent, /已同步 1 项/)
  assert.doesNotMatch(updates()[0].params.content[0].text, /PRIVATE/)
  assert.equal(JSON.parse(updates()[0].params.content[0].text).references[0].clip, 's0')
  await step()
  assert.equal(updates().length, 1)
  mirror.selectionId = '37ae7859-bc00-40e2-be96-134b983a4251'
  mirror.references.push({ asset: 'main', cue: 2, at: 19, frames: 32, track: 'sub' })
  await step()
  assert.equal(updates().length, 2)
  assert.equal(updates().at(-1).params.content.length, 1)
  assert.equal(JSON.parse(updates().at(-1).params.content[0].text).references.length, 2)
  assert.equal(control('picks').rows.length, 2)
  incoming({ method: 'ui/notifications/host-context-changed', params: { 'openai/modelContext': null } })
  assert.equal(control('picks').rows.length, 0)
  const count = requests.length
  await step()
  assert.equal(requests.length, count)
  await follow.onclick()
  mirror.project = 'wrong-project'
  await step()
  assert.deepEqual(updates().at(-1).params.content, [])
  assert.ok(!requests.some((m) => m.method === 'ui/message'))
  incoming({ id: 75, method: 'ui/resource-teardown' })
  const n = requests.length
  await step()
  assert.equal(requests.length, n)
})

test('removing a host chip accepts a faithful legacy reference and rejects stale group IDs', async () => {
  const { act, events, incoming } = await harness()
  const choices = content.map((x) => attachment({ ref: JSON.parse(x.text).cocut }, 'abc'))
  const changed = (items) =>
    incoming({
      method: 'ui/notifications/host-context-changed',
      params: { 'openai/modelContext': { content: items } },
    })
  await act('context', choices)
  changed([attachment({ ref: JSON.parse(choices[1].text).cocut }, 'stale')])
  assert.equal(events.length, 1)
  changed(content.slice(1))
  assert.deepEqual(events.at(-1).keys, ['clip/end'])
})

test('a slow iframe cannot turn explicit local follow into an empty restore or steal the current group', async () => {
  const mirror = {
    project: 'fe3f872c-36ba-453c-a2ea-60dbf56f4b4d',
    live: true,
    selectionId: 'ff693c3b-b8b2-4d3a-996a-c861b44f92fd',
    references: [{ asset: 'main', clip: 's0', at: 0, frames: 48, track: 'v1' }],
  }
  const { editor, control, requests, events, incoming, timeout, launch } = await harness({
    mirror,
    fallback: true,
  })
  const react = () => editor.onmessage({ data: { type: 'ready' } })
  timeout()
  await control('follow').onclick()
  react()
  await setImmediate()
  assert.deepEqual(events, [])
  assert.equal(control('picks').rows.length, 1)
  const updates = () => requests.filter((r) => r.method === 'ui/update-model-context')
  assert.equal(updates().length, 1)
  incoming(launch)
  react()
  await setImmediate()
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'capabilities')
  assert.deepEqual(updates().at(-1).params.content, [])
  assert.equal(control('picks').rows.length, 0)
  assert.ok(!requests.some((r) => r.method === 'ui/message'))
})

test('native follow shows distinct popovers, consumes dismissals and rearms on the next selection', async () => {
  const project = 'fe3f872c-36ba-453c-a2ea-60dbf56f4b4d'
  const mirror = {
    project,
    selectionId: 'ff693c3b-b8b2-4d3a-996a-c861b44f92fd',
    live: true,
    references: ['s1', 's2', 's3'].map((clip) => ({
      asset: 'main',
      name: 'PRIVATE.mov',
      track: 'v1',
      at: 23,
      frames: 42,
      clip,
      version: 3,
    })),
  }
  const { control, requests, incoming, step } = await harness({ mirror, individual: true })
  const follow = control('follow')
  await follow.onclick()
  const updates = () => requests.filter((r) => r.method === 'ui/update-model-context')
  const items = updates()[0].params.content
  assert.equal(items.length, 3)
  assert.notEqual(items[0]._meta['openai/group'].title, items[1]._meta['openai/group'].title)
  assert(
    items.every((i) => !i.text.includes('PRIVATE') && JSON.parse(i.text).selectionId === mirror.selectionId)
  )
  const change = (value) =>
    incoming({ method: 'ui/notifications/host-context-changed', params: { 'openai/modelContext': value } })
  const plain = items.map(({ type, text }) => ({ type, text }))
  change({ updateId: 'remove-1', content: plain.slice(1) })
  assert.equal(control('picks').rows.length, 2)
  change({ updateId: 'remove-2', content: plain.slice(2) })
  assert.equal(control('picks').rows.length, 1)
  assert.equal(control('picks').rows[0].textContent, items[2]._meta['openai/title'])
  change(null)
  assert.equal(control('picks').rows.length, 0)
  await step()
  assert.equal(updates().length, 1)
  mirror.selectionId = 'b6c4364f-89a7-4a8f-8199-97732791c500'
  await step()
  assert.equal(updates().at(-1).params.content.length, 3)
  assert.equal(updates().length, 2)
  assert(!requests.some((r) => r.method === 'ui/message'))
})

const cropRef = {
  capture: '03d8d774-db0e-4fbf-a2ed-5d7939d04db4',
  area: 'cut',
  width: 80,
  height: 40,
  at: 11,
}
const cropFile = { capture: cropRef.capture, data: '/9j/AAAAAP/Z' }
const crop = attachment({ ref: cropRef, title: '成片画面 00:00.46' })
test('the panel groups a frame and pixels, removes them together, and never auto-sends', async () => {
  const { act, incoming, requests, events, accepted } = await harness({ individual: true })
  const picked = [content[0], crop]
  await act('context', picked, '', [cropFile])
  const blocks = requests.at(-1).params.content
  assert.deepEqual(
    blocks.map((x) => x.type),
    ['text', 'image', 'text']
  )
  assert.equal(blocks[1].mimeType, 'image/jpeg')
  assert.equal(blocks[1].data, cropFile.data)
  assert.equal(blocks[1].annotations, undefined)
  assert.deepEqual(blocks[2].annotations.audience, ['assistant'])
  assert.deepEqual(blocks[1]._meta['openai/group'], blocks[2]._meta['openai/group'])
  assert.equal(accepted.at(-1).count, 2)
  assert(!requests.some((r) => r.method === 'ui/message'))
  const change = (items, id) =>
    incoming({
      method: 'ui/notifications/host-context-changed',
      params: { 'openai/modelContext': { content: items, updateId: id } },
    })
  const obsolete = attachment({
    ref: { ...cropRef, capture: 'c1c499a1-db00-4f40-8e07-99b4bcff5376' },
    title: '早先的截图',
  })
  const before = events.length
  change([obsolete], 'obsolete-thumbnail')
  assert.equal(events.length, before)
  change(
    blocks.slice(1).map(({ _meta, ...item }) => item),
    'removed-first'
  )
  assert.deepEqual(events.at(-1).keys, ['capture/' + cropFile.capture])
  change([blocks[2]], 'removed-image')
  assert.deepEqual(events.at(-1).keys, [])
  await act('pin', picked, '', [cropFile])
  const request = requests.at(-1)
  assert.equal(request.method, 'ui/message')
  assert.equal(request.params._meta['openai/message'].send, false)
  assert.equal(request.params.content[1].data, cropFile.data)
  assert.ok(
    request.params.content.every(
      (item) => !item.annotations?.audience || item.annotations.audience.includes('user')
    )
  )
  assert.equal(request.params.content[2].text, picked[1].text)
  const restored = await harness({
    individual: true,
    hostContext: { 'openai/modelContext': { updateId: 'existing', content: blocks } },
  })
  assert.deepEqual(restored.events[1].images, [cropFile])
  assert.equal(restored.events[1].refs[1].at, 11)
})
test('two copies of a clip and a cropped picture expose exactly three individually removable items', async () => {
  const { act, requests, events, incoming } = await harness({ individual: true })
  const id = 'bbf674ad-3d19-43aa-afaa-2a82287f657f'
  const clips = [0, 1].map((i) =>
    attachment(
      { ref: { clip: 's' + i, asset: 'main', track: 'v1', at: 78 * i, frames: 78 }, title: '山色初晓' },
      id,
      i + 1
    )
  )
  const photo = attachment({ ref: cropRef, title: '成片画面' }, id, 3)
  const select = async () => {
    await act('context', [...clips, photo], '', [cropFile])
    const wire = requests.at(-1).params.content
    const visible = wire.filter((x) => !x.annotations?.audience || x.annotations.audience.includes('user'))
    assert.deepEqual(
      visible.map((x) => x.type),
      ['text', 'text', 'image']
    )
    assert.equal(new Set(visible.map((x) => x._meta['openai/group'].title)).size, 3)
    assert.equal(visible.at(-1).data, cropFile.data)
    assert.equal(JSON.parse(wire.at(-1).text).cocut.at, cropRef.at)
    return wire
  }
  const change = (items, updateId) =>
    incoming({
      method: 'ui/notifications/host-context-changed',
      params: { 'openai/modelContext': items ? { content: items, updateId } : null },
    })
  const blocks = await select()
  change(blocks.slice(1), 'dismiss-first')
  assert.deepEqual(events.at(-1).keys, ['clip/s1', 'capture/' + cropFile.capture])
  change(
    blocks.slice(1).filter((x) => x.type !== 'image'),
    'dismiss-photo'
  )
  assert.deepEqual(events.at(-1).keys, ['clip/s1'])
  change(null)
  assert.deepEqual(events.at(-1).keys, [])
  await select()
  assert(!requests.some((r) => r.method === 'ui/message'))
})

test('a text-only host retains metadata, missing or unrelated image bytes are never attached', async () => {
  const { act, requests, accepted } = await harness()
  await act('context', [crop], '', [cropFile])
  assert.deepEqual(requests.at(-1).params.content, [crop])
  const count = requests.length
  await act('context', [crop], '', [])
  await act('context', content, '', [cropFile])
  await act('context', [crop], '', [{ capture: cropFile.capture, data: 'file:///private' }])
  assert.equal(requests.length, count)
  assert.equal(accepted.length, 1)
})
test('a follow-only app fetches the exact crop once per new selection and never polls for pixels again', async () => {
  const mirror = {
    project: 'fe3f872c-36ba-453c-a2ea-60dbf56f4b4d',
    selectionId: 'ff693c3b-b8b2-4d3a-996a-c861b44f92fd',
    live: true,
    references: [cropRef],
  }
  const { control, requests, step } = await harness({ individual: true, mirror, pictures: [cropFile] })
  await control('follow').onclick()
  const pulls = () =>
    requests.filter((r) => r.method === 'resources/read' && r.params.uri.endsWith('/images'))
  assert.equal(pulls().length, 1)
  assert.equal(
    pulls()[0].params.uri,
    'cocut://projects/' + mirror.project + '/selection/' + mirror.selectionId + '/images'
  )
  const blocks = requests.find((r) => r.method === 'ui/update-model-context').params.content
  assert.equal(blocks[0].type, 'image')
  assert.equal(blocks[0].data, cropFile.data)
  assert.deepEqual(blocks[1].annotations.audience, ['assistant'])
  await step()
  assert.equal(pulls().length, 1)
  mirror.references = []
  await step()
  assert.deepEqual(requests.at(-1).params.content, [])
})

test('Lab selections replace native context, preserve text-only clips and accept host removal', async () => {
  const { references } = await import('../lab/web/references.js')
  const { act, requests, incoming, events } = await harness({ individual: true })
  const s = {
    selectionId: 'local-1',
    revision: 7,
    rate: '30/1',
    project: 'test',
    items: [
      {
        clip: 'title1',
        track: '图文',
        type: 'title',
        text: '7天',
        timeline: { start: 46, endExclusive: 103, time: '00:01.533 – 00:03.433' },
        frames: 57,
      },
      {
        clip: 'shot1',
        track: '主视频',
        type: 'video',
        name: '镜头 1',
        asset: 'main',
        timeline: { start: 46, endExclusive: 103, time: '00:01.533 – 00:03.433' },
        source: { start: 80, endExclusive: 137 },
        frames: 57,
      },
    ],
  }
  const both = references(s)
  await act('context', both)
  assert.deepEqual(requests.at(-1).params.content, both)
  assert.match(both[0]._meta['openai/title'], /7天/)
  assert.equal(JSON.parse(both[1].text).cocut.from, 80)
  incoming({
    method: 'ui/notifications/host-context-changed',
    params: { 'openai/modelContext': { updateId: 'dismiss', content: both.slice(0, 1) } },
  })
  assert.deepEqual(events.at(-1).keys, ['clip/title1'])
  await act('context', both.slice(1))
  assert.deepEqual(requests.at(-1).params.content, both.slice(1))
  await act('context', [])
  assert.deepEqual(requests.at(-1).params.content, [])
  assert(!requests.some((x) => x.method === 'ui/message'))
})
