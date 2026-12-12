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
async function harness({ messaging = true, decline = false, hostContext } = {}) {
  const requests = [],
    events = [],
    accepted = [],
    editor = { postMessage: (m) => (m.type === 'accepted' ? accepted : events).push(structuredClone(m)) }
  const origin = 'https://chat.example'
  let receive, resize, editorSrc
  const style = {}
  function incoming(data, source = parent) {
    receive({ data: { jsonrpc: '2.0', ...data }, origin, source })
  }
  const parent = {
    postMessage(message) {
      const { id, method } = message
      requests.push(structuredClone(message))
      if (id === undefined) return
      const hostCapabilities = {
        experimental: messaging ? { 'openai/message': {} } : {},
        updateModelContext: { text: {} },
      }
      const result =
        method === 'ui/initialize'
          ? { hostCapabilities, hostContext }
          : method === 'ui/update-model-context'
            ? { _meta: { 'openai/modelContext': { updateId: 'context-' + id } } }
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
      getElementById: () => ({}),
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
    MessageChannel: class {
      port1 = editor
      port2 = {}
    },
    setTimeout() {},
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
      },
    },
  }
  incoming(launch, {})
  assert.equal(editor.onmessage, undefined)
  incoming(launch)
  const act = async (type, items = content, note) => {
    editor.onmessage({ data: { type, content: items, note } })
    await setImmediate()
  }
  await act('ready')
  assert.equal(events[0].pin, messaging)
  return { requests, accepted, events, act, incoming, style, resize, window, editorSrc }
}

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
  assert.deepEqual(events[0], { type: 'capabilities', pin: true, context: true, fullscreen: true })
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
