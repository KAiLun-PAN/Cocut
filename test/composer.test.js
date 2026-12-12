import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { composer } from '../public/composer.js'
import { references, maxRefs, cueReference, attachment } from '../public/references.js'

// The same editor component runs in the embedded app and in an ordinary tab.
// Stub DOM primitives here so the actual selection logic runs in both modes.
function fixture(t, { embedded = true, early = false, restore, onReferences } = {}) {
  const state = {
    id: randomUUID(),
    version: 1,
    revision: 0,
    status: 'ready',
    name: 'sample',
    analysis: { meta: { rate: '24/1', fps: 24 } },
    assets: [
      { id: randomUUID(), name: 'intro', revision: 1, kind: 'video', status: 'ready' },
      { id: randomUUID(), name: 'chime', revision: 1, kind: 'audio', status: 'ready' },
    ],
  }
  const draft = {
    layers: [
      { id: 'intro', asset: state.assets[0].id, track: 'v2', at: 0, from: 0, frames: 78, revision: 1 },
      { id: 'bell', asset: state.assets[1].id, track: 'a3', at: 291, from: 0, frames: 42, revision: 1 },
    ],
    captions: Array.from({ length: 9 }, (_, i) => ({
      id: i + 1,
      start: i,
      end: i + 1,
      text: 'Line' + (i + 1),
    })),
  }
  const read = () => ({ state, draft })
  const elements = new Map()
  const node = () => ({
    children: [],
    value: '',
    hidden: true,
    setAttribute() {},
    removeAttribute() {},
    focus() {},
    scrollIntoView() {},
    append(item) {
      this.children.push(item)
    },
    replaceChildren() {
      this.children = []
    },
    querySelector() {
      return {}
    },
    setRangeText() {
      this.value = ''
    },
  })
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, node())
    return elements.get(id)
  }
  const messages = [],
    writes = [],
    toasts = []
  const port = { postMessage: (event) => messages.push(structuredClone(event)) }
  let connect
  const window = {
    parent: {},
    addEventListener(name, fn) {
      if (name === 'message') connect = fn
    },
    removeEventListener() {
      connect = null
    },
  }
  if (!embedded) window.parent = window
  const document = {
    getElementById: get,
    createElement: node,
    body: { classList: { toggle() {} } },
    addEventListener() {},
  }
  const location = { pathname: '/embed-' + 'a'.repeat(36) + '.html' }
  for (const [name, value] of Object.entries({ window, document, location })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (old) Object.defineProperty(globalThis, name, old)
      else delete globalThis[name]
    })
  }
  const api = async (route, data, id) => {
    writes.push(structuredClone({ route, data, id }))
    return route === 'desktop-ready' ? { connectionId: 'session' } : {}
  }
  if (restore) Object.assign(state, restore(references(read())))
  const chat = composer({ read, api, onReferences, toast: (s) => toasts.push(s), bin: { getItem() {} } })
  const notify = (type, event) => port.onmessage({ data: { type, ...event } })
  const mount = () => {
    connect({ source: window.parent, data: 'cocut:connect', ports: [port] })
    notify('capabilities', { context: true, pin: true, fullscreen: true })
  }
  chat.refresh()
  if (embedded && !early) mount()
  const [intro, bell] = draft.layers.map(({ id, revision, ...clip }) => ({ clip: id, ...clip }))
  const cues = draft.captions.map((c) => cueReference(c, 24))
  const keys = () => chat.references().map((x) => x.clip || x.cue || x.name)
  const contexts = () => messages.filter((m) => m.type === 'context')
  return {
    chat,
    notify,
    get,
    mount,
    contexts,
    state,
    draft,
    read,
    intro,
    bell,
    cues,
    keys,
    messages,
    writes,
    toasts,
  }
}

test('temporary selection replaces a cross-track group, even during an in-flight draft', async (t) => {
  const { chat, notify, get, intro, bell, cues, keys, messages, writes } = fixture(t)
  chat.select(intro)
  chat.select(bell, { shiftKey: true })
  assert.deepEqual(keys(), ['intro', 'bell'])
  get('chatToggle').onclick()
  assert(get('chatToggle').disabled)
  get('chatToggle').onclick()
  chat.select(cues[3])
  notify('pinned')
  assert.deepEqual(keys(), [4])
  const pins = messages.filter((m) => m.type === 'pin')
  assert.equal(pins.length, 1)
  assert.deepEqual(
    pins[0].content.map((x) => JSON.parse(x.text).cocut.clip),
    ['intro', 'bell']
  )
  await setImmediate()
  assert.deepEqual(writes.at(-1).data.refs, chat.references())
  chat.select(null)
  assert.deepEqual(keys(), [])
})

test('a ninth selection does not silently replace the eighth and modifiers can toggle one item', (t) => {
  const { chat, cues, keys, contexts, toasts } = fixture(t)
  for (const cue of cues) chat.select(cue, { metaKey: true })
  assert.equal(keys().length, maxRefs)
  assert.deepEqual(keys(), [1, 2, 3, 4, 5, 6, 7, 8])
  assert.equal(contexts().length, 8)
  assert.match(toasts.at(-1), /8/)
  chat.select(cues[3], { ctrlKey: true })
  chat.select(cues[8], { shiftKey: true })
  assert.deepEqual(keys(), [1, 2, 3, 5, 6, 7, 8, 9])
  chat.select(null)
  assert.deepEqual(contexts().at(-1).content, [])
})

test('explicit @ picks survive plain clicks and Escape in a standalone tab', (t) => {
  const { chat, get, intro, bell, cues, keys } = fixture(t, { embedded: false })
  const ask = get('ask')
  ask.value = '@Line5'
  ask.selectionStart = ask.value.length
  ask.oninput({})
  const menu = get('matches')
  assert.equal(menu.children.length, 1)
  menu.children[0].onclick()
  chat.select(intro)
  chat.select(bell, { shiftKey: true })
  assert.deepEqual(keys(), [5, 'intro', 'bell'])
  chat.select(cues[1])
  assert.deepEqual(keys(), [5, 2])
  chat.select(null)
  assert.deepEqual(keys(), [5])
})

test('an early selection reaches the host and rejection allows reattachment with no automatic retry', (t) => {
  const { chat, mount, get, intro, bell, messages, contexts, keys, notify } = fixture(t, { early: true })
  chat.select(intro)
  chat.select(bell)
  assert.equal(messages.length, 0)
  mount()
  assert.deepEqual(
    messages.map((x) => x.type),
    ['ready', 'context']
  )
  assert.equal(JSON.parse(contexts()[0].content[0].text).cocut.clip, 'bell')
  get('chatToggle').onclick()
  notify('error', { action: 'pin', message: 'declined' })
  assert.deepEqual(keys(), ['bell'])
  chat.select(bell)
  assert.equal(contexts().length, 2)
  assert.equal(messages.filter((x) => x.type === 'pin').length, 1)
})

test('host restoration verifies every media revision and respects a later click and project switch', async (t) => {
  const { chat, read, state, notify, keys, contexts, bell, writes } = fixture(t)
  const ref = references(read()).find((x) => x.ref.clip === 'intro').ref
  notify('restore', { refs: [ref, { ...ref, mediaRevision: 5 }, { ...ref, project: randomUUID() }] })
  assert.deepEqual(keys(), ['intro'])
  assert.equal(contexts().at(-1).content.length, 1)
  chat.select(bell)
  notify('removed', { previous: [JSON.stringify({ cocut: ref })], keys: [] })
  assert.deepEqual(keys(), ['bell'])
  notify('removed', {
    previous: contexts()
      .at(-1)
      .content.map((x) => x.text),
    keys: [],
  })
  assert.deepEqual(keys(), [])
  state.selection = bell
  state.references = [ref]
  state.id = randomUUID()
  chat.refresh()
  assert.deepEqual(keys(), [])
  await setImmediate()
  assert.ok(writes.every((x) => x.id === ref.project))
})

test('a current host attachment remounts once without echoing or reviving a cleared item', (t) => {
  const { chat, read, state, notify, keys, contexts } = fixture(t)
  const intro = references(read()).find((x) => x.ref.clip === 'intro')
  notify('restore', { refs: [intro.ref] })
  assert.deepEqual(keys(), ['intro'])
  assert.equal(contexts().length, 0)
  notify('removed', { keys: [], previous: [attachment(intro).text] })
  chat.refresh()
  assert.deepEqual(keys(), [])
  chat.select({ asset: 'main' })
  state.revision++
  chat.refresh()
  assert.deepEqual(contexts().at(-1).content, [])
})

test('in-place edits and undo refresh both references without recreating a dismissed one', async (t) => {
  const { chat, draft, bell, intro, keys, writes } = fixture(t)
  chat.select(intro)
  chat.select(bell, { shiftKey: true })
  for (const at of [66, 291]) {
    draft.layers[1].at = at
    chat.select({ ...bell, at }, { keepReferences: true })
    assert.deepEqual(keys(), ['intro', 'bell'])
    assert.equal(chat.references()[1].at, at)
  }
  chat.select(null)
  chat.select(bell, { keepReferences: true })
  assert.deepEqual(keys(), [])
  await setImmediate()
  assert.deepEqual(writes.at(-1).data.refs, [])
})

test('embedded diagnostics wait for the connection and forward counts only', async (t) => {
  const { state, mount, notify, writes } = fixture(t, { early: true })
  state.desktop = true
  mount()
  for (const kind of ['selection', 'draft'])
    notify('accepted', { kind, count: 2, note: 'private', other: 'ignored' })
  await setImmediate()
  assert.deepEqual(
    writes.map((x) => x.route),
    ['desktop-ready', 'desktop-accepted', 'desktop-accepted']
  )
  assert.deepEqual(
    writes.slice(1).map((x) => x.data),
    ['selection', 'draft'].map((kind) => ({ connectionId: 'session', kind, count: 2 }))
  )
})

test('reload keeps explicit @ picks distinct from a temporary multiselection', async (t) => {
  const visible = []
  const { chat, cues, writes, keys } = fixture(t, {
    embedded: false,
    restore: (rows) => ({
      references: ['caption/5-96', 'clip/intro', 'clip/bell'].map(
        (k) => rows.find((row) => row.key === k).ref
      ),
      referencePins: ['caption/5-96'],
    }),
    onReferences: (refs) => visible.push(refs),
  })
  assert.deepEqual(keys(), [5, 'intro', 'bell'])
  assert.deepEqual(visible.at(-1), ['caption/5-96', 'clip/intro', 'clip/bell'])
  chat.select(cues[2])
  assert.deepEqual(keys(), [5, 3])
  assert.deepEqual(visible.at(-1), ['caption/5-96', 'caption/3-48'])
  chat.select(null)
  assert.deepEqual(keys(), [5])
  await setImmediate()
  assert.equal(writes.at(-1).data.pinCount, 1)
})

test('reloading a Shift selection never turns any of its clips into @ picks', (t) => {
  const { chat, keys, cues } = fixture(t, {
    embedded: false,
    restore: (rows) => ({
      references: rows.filter((row) => row.ref.clip).map((row) => row.ref),
      referencePins: [],
    }),
  })
  assert.deepEqual(keys(), ['intro', 'bell'])
  chat.select(cues[0])
  assert.deepEqual(keys(), [1])
})
