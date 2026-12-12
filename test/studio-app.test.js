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
async function harness({ messaging = true, decline = false } = {}) {
  const requests = [],
    events = [],
    editor = { postMessage: (m) => events.push(structuredClone(m)) }
  const origin = 'https://chat.example'
  let receive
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
      const result = method === 'ui/initialize' ? { hostCapabilities } : {}
      queueMicrotask(() =>
        incoming(
          method === 'ui/message' && decline
            ? { id, error: { code: -32602, message: 'Unsupported' } }
            : { id, result }
        )
      )
    },
  }
  runInNewContext(src, {
    window: {
      addEventListener(name, callback) {
        if (name === 'message') receive = callback
      },
    },
    document: {
      getElementById: () => ({}),
      createElement: () => ({ contentWindow: { postMessage() {} }, remove() {} }),
      body: {
        append(frame) {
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
  const act = async (type, items = content) => {
    editor.onmessage({ data: { type, content: items } })
    await setImmediate()
  }
  await act('ready')
  assert.equal(events[0].pin, messaging)
  return { requests, events, act, incoming }
}

test('embedded selection is removable and pinning requests only the unsent active draft', async () => {
  const { act, incoming, requests, events } = await harness()
  await act('context')
  assert.equal(requests.at(-1).method, 'ui/update-model-context')
  assert.ok(!requests.some((x) => x.method === 'ui/message'))
  const one = content.slice(1)
  incoming({
    method: 'ui/notifications/host-context-changed',
    params: { 'openai/modelContext': { content: one } },
  })
  assert.deepEqual(events.at(-1), { type: 'removed', keys: ['clip/end'] })
  await act('pin', one)
  assert.deepEqual(requests.at(-2).params.content, [])
  const message = requests.at(-1)
  assert.equal(message.method, 'ui/message')
  assert.deepEqual(message.params._meta['openai/message'], { target: 'active', send: false })
  assert.deepEqual(message.params.content, one)
  assert.deepEqual(events.at(-1), { type: 'pinned' })
})

test('a host without explicit draft capability receives no message, even on pin', async () => {
  const { act, requests, events } = await harness({ messaging: false })
  await act('context')
  await act('pin')
  assert.ok(!requests.some((x) => x.method === 'ui/message'))
  assert.equal(events.at(-1).type, 'error')
})

test('malformed content is ignored and a rejected draft is never retried or reported as accepted', async () => {
  const { act, requests, events } = await harness({ decline: true })
  await act('pin', [{ type: 'text', text: 'do not send' }])
  await act('pin', Array(9).fill(content[0]))
  assert.ok(!requests.some((x) => x.method === 'ui/message'))
  await act('pin')
  assert.equal(requests.filter((x) => x.method === 'ui/message').length, 1)
  assert.equal(events.at(-1).type, 'error')
  assert.ok(!events.some((x) => x.type === 'pinned'))
})
