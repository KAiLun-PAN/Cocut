import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { composer } from '../public/composer.js'
import { references, maxRefs, cueReference, attachment } from '../public/references.js'

// The same editor component runs in the embedded app and in an ordinary tab.
// Stub DOM primitives here so the actual selection logic runs in both modes.
function fixture(
  t,
  {
    embedded = true,
    early = false,
    restore,
    onReferences,
    client,
    annotation,
    requested,
    clearFocus,
    count = 9,
  } = {}
) {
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
    captions: Array.from({ length: count }, (_, i) => ({
      id: i + 1,
      start: i,
      end: i + 1,
      text: 'Line' + (i + 1),
    })),
  }
  const data = { state, draft }
  const read = () => ({ ...data })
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
  const handlers = {}
  const window = {
    parent: {},
    getSelection: () => '',
    addEventListener(name, fn) {
      if (name === 'message') connect = fn
    },
    removeEventListener() {
      connect = null
    },
  }
  if (!embedded) window.parent = window
  const document = {
    oai: { annotation },
    getElementById: get,
    createElement: node,
    body: { classList: { toggle() {} } },
    querySelector: () => null,
    addEventListener(name, receive) {
      handlers[name] = receive
    },
  }
  const location = {
    pathname: '/embed-' + 'a'.repeat(36) + '.html',
    search: requested ? '?selectionId=' + requested : '',
  }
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
    if (route === 'copy-images') return { count: 2 }
    return route === 'desktop-ready' ? { connectionId: 'session' } : route === 'state' ? state : {}
  }
  if (restore) Object.assign(state, restore(references(read())))
  const chat = composer({
    client,
    read,
    api,
    clearFocus:
      clearFocus &&
      (() => {
        state.selection = null
        chat.select(null, { keepReferences: true })
      }),
    onReferences,
    toast: (s) => toasts.push(s),
    bin: { getItem() {} },
  })
  const notify = (type, event) => port.onmessage({ data: { type, ...event } })
  const mount = () => {
    connect({ source: window.parent, data: 'cocut:connect', ports: [port] })
    notify('capabilities', { context: true, pin: true, fullscreen: true, presentation: true })
  }
  chat.refresh()
  if (embedded && !early) mount()
  const [intro, bell] = draft.layers.map(({ id, revision, ...clip }) => ({ clip: id, ...clip }))
  const cues = draft.captions.map((c) => cueReference(c, 24))
  const keys = () => chat.references().map((x) => x.clip || x.cue || x.name)
  const contexts = () => messages.filter((m) => m.type === 'context')
  return {
    chat,
    handlers,
    notify,
    get,
    mount,
    contexts,
    state,
    draft,
    read,
    data,
    intro,
    bell,
    cues,
    keys,
    messages,
    writes,
    toasts,
  }
}

test('one local thumbnail per clip is display-only and never includes a preview URL', async (t) => {
  const { chat, contexts, intro, bell, writes, notify } = fixture(t)
  const source = { complete: true, naturalWidth: 240, naturalHeight: 120, src: 'http://127.0.0.1/private' }
  document.querySelectorAll = (s) => (s === '[data-clip="intro"] img' ? [source, source, source] : [])
  const create = document.createElement
  document.createElement = (name) =>
    name === 'canvas'
      ? {
          getContext: () => ({ drawImage() {} }),
          toDataURL() {
            assert.equal(this.width, 80)
            assert.equal(this.height, 40)
            return 'data:image/jpeg;base64,/9j/1234'
          },
        }
      : create()
  chat.select(intro)
  chat.select(bell, { shiftKey: true })
  const { content } = contexts().at(-1)
  assert.deepEqual(content[0]._meta['openai/thumbnail'], {
    src: 'data:image/jpeg;base64,/9j/1234',
    mimeType: 'image/jpeg',
  })
  assert.ok(!content[1]._meta['openai/thumbnail'])
  assert.ok(!JSON.stringify(content).includes(source.src))
  assert.ok(!content[0].text.includes('base64'))
  await chat.flushed()
  assert.ok(!JSON.stringify(writes).includes('base64'))
  source.complete = false
  notify('removed', { keys: ['clip/intro'], previous: content.map((x) => x.text) })
  assert.equal(chat.references().length, 1)
  assert.ok(!contexts().at(-1).content[0]._meta['openai/thumbnail'])
})

test('image copy is an explicit local gesture for this selection and does not take over typing', async (t) => {
  const client = randomUUID()
  const { chat, handlers, get, intro, bell, state, writes, toasts } = fixture(t, {
    embedded: false,
    client,
  })
  state.imageCopyLimit = 16
  chat.select(intro)
  chat.select(bell, { shiftKey: true })
  await chat.flushed()
  const copies = () => writes.filter((w) => w.route === 'copy-images')
  const item = get('copyImages')
  assert.equal(item.hidden, false)
  let intercepted = 0
  const shortcut = {
    isTrusted: true,
    code: 'KeyC',
    key: 'C',
    shiftKey: true,
    target: {},
    preventDefault() {
      intercepted++
    },
  }
  for (const extra of [
    { isTrusted: false },
    { target: { closest: () => true } },
    { isComposing: true },
    { repeat: true },
    { defaultPrevented: true },
    { metaKey: true },
    { altKey: true },
  ]) {
    handlers.keydown({ ...shortcut, ...extra })
  }
  await item.onclick({ isTrusted: false })
  window.getSelection = () => 'some regular text'
  handlers.copy(shortcut)
  window.getSelection = () => ''
  document.querySelector = () => ({ open: true })
  handlers.keydown(shortcut)
  document.querySelector = () => null
  await setImmediate()
  assert.equal(intercepted, 0)
  assert.equal(copies().length, 0)
  handlers.keydown(shortcut)
  await setImmediate()
  assert.equal(intercepted, 1)
  assert.deepEqual(copies(), [
    { route: 'copy-images', data: { client, selectionId: chat.selectionId() }, id: state.id },
  ])
  assert.match(toasts.at(-1), /已复制 2 张图片/)
  handlers.keydown({ ...shortcut, shiftKey: false, metaKey: true })
  await setImmediate()
  await handlers.copy(shortcut)
  await item.onclick({ isTrusted: true })
  assert.equal(copies().length, 4)
  const pending = item.onclick({ isTrusted: true })
  chat.select(intro)
  await pending
  assert.equal(copies().length, 4)
  assert.match(toasts.at(-1), /选区已更新/)
  state.imageCopyLimit = 1
  chat.select(bell, { shiftKey: true })
  assert.ok(item.disabled)
  handlers.keydown(shortcut)
  assert.equal(copies().length, 4)
})

test('each selected item has its own named composer group before any draft or send', async (t) => {
  const { chat, contexts, intro, bell, cues, messages, notify, keys } = fixture(t)
  chat.select(intro)
  assert.match(contexts().at(-1).content[0]._meta['openai/group'].title, /V2.*intro/)
  chat.select(bell, { shiftKey: true })
  chat.select(cues[2], { metaKey: true })
  const { content, selectionId } = contexts().at(-1)
  assert.equal(new Set(content.map((x) => x._meta['openai/group'].title)).size, 3)
  assert(content.every((x) => JSON.parse(x.text).selectionId === selectionId))
  assert(!messages.some((m) => m.type === 'pin'))
  notify('removed', { keys: ['clip/bell'], previous: content.map((x) => x.text) })
  assert.deepEqual(keys(), ['bell'])
  assert.notEqual(contexts().at(-1).selectionId, selectionId)
  assert.equal(contexts().at(-1).content.length, 1)
})

test('temporary selection replaces a cross-track group, even during an in-flight draft', async (t) => {
  const { chat, notify, get, intro, bell, cues, keys, messages, writes } = fixture(t)
  chat.select(intro)
  chat.select(bell, { shiftKey: true })
  assert.deepEqual(keys(), ['intro', 'bell'])
  get('attachGroup').onclick()
  assert(get('attachGroup').disabled)
  get('attachGroup').onclick()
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

test('a full selection is atomic, overflow never evicts an item, and modifiers toggle single refs', (t) => {
  const { chat, cues, keys, contexts, toasts } = fixture(t, { count: maxRefs + 1 })
  const full = cues.slice(0, maxRefs).map((cue) => 'caption/' + cue.cue + '-' + cue.at)
  chat.region(full)
  assert.deepEqual(
    keys(),
    cues.slice(0, maxRefs).map((c) => c.cue)
  )
  assert.equal(contexts().length, 1)
  chat.select(cues[maxRefs], { metaKey: true })
  assert.equal(keys().length, maxRefs)
  assert.equal(contexts().length, 1)
  assert.ok(toasts.at(-1).includes(String(maxRefs)))
  assert.throws(() => chat.region([...full, 'clip/bell']), /超过/)
  chat.select(cues[3], { ctrlKey: true })
  chat.select(cues[maxRefs], { shiftKey: true })
  assert.deepEqual(
    keys(),
    cues.filter((_, i) => i !== 3).map((c) => c.cue)
  )
  chat.select(null)
  assert.deepEqual(contexts().at(-1).content, [])
})

test('the editor exposes only the selection and no second chat input', async (t) => {
  const { readFile } = await import('node:fs/promises')
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8')
  assert.doesNotMatch(html, /id="(?:composer|chatToggle|ask|give|composeBox|openStudio|matches)"|>Codex</)
  const { chat, get, intro, bell, keys } = fixture(t, { embedded: false })
  chat.select(intro)
  chat.select(bell, { shiftKey: true })
  assert.equal(get('attachGroup').hidden, true)
  const row = get('mentions').children[0]
  row.children[1].onclick()
  assert.deepEqual(keys(), ['bell'])
  chat.select(null)
  assert.deepEqual(keys(), [])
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
  get('attachGroup').onclick()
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
  const { chat, read, state, notify, keys, contexts, get } = fixture(t)
  const intro = references(read()).find((x) => x.ref.clip === 'intro')
  notify('restore', { refs: [intro.ref] })
  assert.deepEqual(keys(), ['intro'])
  assert.equal(contexts().length, 0)
  assert.equal(get('readState').textContent, '已附加 1 项')
  notify('removed', { keys: [], previous: [attachment(intro).text] })
  chat.refresh()
  assert.deepEqual(keys(), [])
  chat.select({ asset: 'main' })
  state.revision++
  chat.refresh()
  assert.deepEqual(contexts().at(-1).content, [])
})

test('stale context from another project cannot deselect a clip in the current project', async (t) => {
  const { chat, read, notify, writes, keys, contexts } = fixture(t)
  const ref = references(read()).find((x) => x.ref.clip === 'intro').ref
  notify('restore', { refs: [{ ...ref, project: randomUUID() }], selectionId: randomUUID() })
  await chat.flushed()
  assert.deepEqual(keys(), [])
  assert.deepEqual(contexts().at(-1).content, [])
  assert(!writes.some((w) => w.route === 'references'))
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

test('click mode toggles across media types and shows a read receipt for the exact group only', async (t) => {
  const client = randomUUID()
  const { chat, get, keys, state, intro, bell, cues, writes } = fixture(t, { client, embedded: false })
  get('multiPick').onclick()
  chat.select({ asset: state.assets[0].id }, {})
  chat.select(intro, {})
  const old = chat.selectionId()
  chat.select(bell, {})
  chat.select(cues[0], {})
  assert.deepEqual(keys(), ['intro', 'intro', 'bell', 1])
  assert.equal(get('readState').textContent, '已选 4 项')
  const current = chat.selectionId()
  await chat.flushed()
  assert.equal(writes.at(-1).data.client, client)
  assert.equal(writes.at(-1).data.selectionId, current)
  chat.readByAgent(old)
  assert.equal(get('readState').textContent, '已选 4 项')
  chat.readByAgent(current)
  assert.equal(get('readState').textContent, '已读取 4 项')
  chat.select(bell, {})
  assert.deepEqual(keys(), ['intro', 'intro', 1])
  assert.equal(get('readState').textContent, '已选 3 项')
  get('clearRefs').onclick()
  await chat.flushed()
  assert.equal(get('refStatus').hidden, true)
  assert.deepEqual(writes.at(-1).data.refs, [])
})

test('normal selections sync silently, an explicit @ annotates the exact group with no screenshot or draft', async (t) => {
  const calls = []
  let accepted = false
  const annotation = {
    request: (target, options) => {
      calls.push({ target, options })
      return { accepted }
    },
  }
  const { chat, get, toasts, intro, bell, writes } = fixture(t, {
    client: randomUUID(),
    embedded: false,
    annotation,
  })
  chat.select(intro, { type: 'click', isTrusted: true })
  chat.select(bell, { ctrlKey: true })
  assert.equal(calls.length, 0)
  assert.equal(get('attachGroup').hidden, false)
  get('attachGroup').onclick()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].target, get('readState'))
  const { metadata, initialComment, omitScreenshot } = calls[0].options
  assert.ok(omitScreenshot)
  assert.equal(initialComment, undefined)
  assert.equal(metadata.selectionId, chat.selectionId())
  assert.equal(metadata.count, 2)
  assert.match(metadata.items, /V2 intro @0\+78.*A3 bell @291\+42/)
  assert.ok(Object.keys(metadata).length <= 6)
  assert.match(toasts.at(-1), /选区已保留/)
  accepted = true
  get('attachGroup').onclick()
  assert.match(toasts.at(-1), /由你发送/)
  assert.equal(get('readState').textContent, '已选 2 项')
  await chat.flushed()
  assert.ok(writes.every((w) => w.route === 'references'))
})

test('ripple trims move focused captions and dropping a repeated cue never substitutes a copy', async (t) => {
  const { chat, draft, state, cues, writes } = fixture(t, { embedded: false })
  state.selection = cues[3]
  chat.select(cues[3])
  const old = chat.selectionId()
  const cue = draft.captions[3]
  cue.start -= 4 / 24
  cue.end -= 4 / 24
  chat.select(state.selection, { keepReferences: true })
  assert.equal(state.selection.at, 68)
  assert.equal(chat.references()[0].at, 68)
  assert.notEqual(chat.selectionId(), old)
  await chat.flushed()
  assert.equal(writes.at(-1).data.selection.at, 68)
  draft.captions.push({ ...cue, start: 21, end: 21.5 })
  chat.select(undefined)
  assert.equal(state.selection, null)
  assert.deepEqual(chat.references(), [])
})

test('host chips carry one group ID and explicit draft pinning keeps the targets available to the editing tool', async (t) => {
  const { chat, contexts, get, intro, bell, notify, keys, writes } = fixture(t, { client: randomUUID() })
  chat.select(intro)
  chat.select(bell, { metaKey: true })
  const id = chat.selectionId()
  const ctx = contexts().at(-1)
  assert.deepEqual(
    ctx.content.map((x) => JSON.parse(x.text).selectionId),
    [id, id]
  )
  notify('accepted', { selectionId: contexts()[0].selectionId, count: 2, kind: 'selection' })
  assert.equal(get('readState').textContent, '已选 2 项')
  notify('accepted', { selectionId: id, count: 2, kind: 'selection' })
  assert.equal(get('readState').textContent, '已附加 2 项')
  get('attachGroup').onclick()
  notify('pinned')
  await chat.flushed()
  assert.equal(contexts().length, 2)
  assert.equal(writes.at(-1).data.selectionId, id)
  assert.deepEqual(keys(), ['intro', 'bell'])
})

test('a stale tab clears just its own host chips without reclaiming the active selection', async (t) => {
  const { chat, contexts, keys, intro, bell, writes, get } = fixture(t)
  chat.select(intro)
  const first = chat.selectionId()
  chat.select(bell, { shiftKey: true })
  await chat.flushed()
  const before = writes.length
  chat.released(first)
  assert.deepEqual(keys(), ['intro', 'bell'])
  chat.released(chat.selectionId())
  await chat.flushed()
  assert.deepEqual(keys(), [])
  assert.deepEqual(contexts().at(-1).content, [])
  assert.equal(writes.length, before)
  assert.equal(get('refStatus').hidden, true)
})

for (const mode of [
  'ordinary tab',
  'new conversation',
  'requested group',
  'expired group',
  'unsaved group',
]) {
  test('opening ' + mode + ' preserves ownership unless an exact transfer was requested', async (t) => {
    const liveGroup = randomUUID()
    const transfer = mode === 'requested group'
    const { chat, contexts, keys, writes } = fixture(t, {
      embedded: mode !== 'ordinary tab',
      requested: mode === 'expired group' ? randomUUID() : mode.endsWith('group') ? liveGroup : undefined,
      restore: (rows) => ({
        liveGroup,
        references: rows
          .filter((x) => x.ref.clip)
          .map((x) => ({ ...x.ref, unsaved: mode === 'unsaved group' })),
      }),
    })
    await chat.flushed()
    assert.deepEqual(keys(), transfer ? ['intro', 'bell'] : [])
    assert.equal(contexts().length, transfer ? 1 : 0)
    const posts = writes.filter((x) => x.route === 'references')
    assert.equal(posts.length, transfer ? 1 : 0)
    if (transfer) {
      assert.equal(chat.selectionId(), liveGroup)
      assert.equal(posts[0].data.selectionId, liveGroup)
      assert.equal(contexts()[0].selectionId, liveGroup)
    }
  })
}

test('removing a focused chip also clears the inspector but keeps other references', async (t) => {
  const { chat, contexts, keys, writes, get, state, intro, bell, notify } = fixture(t, { clearFocus: true })
  chat.select(intro)
  state.selection = bell
  chat.select(bell, { shiftKey: true })
  notify('removed', {
    keys: ['clip/intro'],
    previous: contexts()
      .at(-1)
      .content.map((x) => x.text),
  })
  await chat.flushed()
  assert.deepEqual(keys(), ['intro'])
  assert.equal(state.selection, null)
  assert.equal(writes.at(-1).data.selection, null)
  state.selection = intro
  get('clearRefs').onclick()
  await chat.flushed()
  assert.equal(state.selection, null)
  assert.deepEqual(writes.at(-1).data.refs, [])
})

test('a fresh click reattaches a consumed item even if the host did not send a clear event', async (t) => {
  const { chat, notify, keys, contexts, intro, get, writes } = fixture(t)
  chat.select(intro, {})
  const old = contexts().at(-1)
  notify('accepted', { kind: 'selection', selectionId: old.selectionId, count: 1 })
  assert.equal(get('readState').textContent, '已附加 1 项')
  chat.select(intro, {})
  const next = contexts().at(-1)
  assert.notEqual(next.selectionId, old.selectionId)
  notify('removed', { previous: old.content.map((x) => x.text), keys: [] })
  notify('accepted', { kind: 'selection', selectionId: old.selectionId, count: 1 })
  assert.equal(get('readState').textContent, '已选 1 项')
  assert.deepEqual(keys(), ['intro'])
  notify('removed', { previous: next.content.map((x) => x.text), keys: [] })
  assert.deepEqual(keys(), [])
  chat.select(intro, {})
  assert.equal(contexts().length, 3)
  await chat.flushed()
  assert.equal(writes.at(-1).data.selectionId, contexts().at(-1).selectionId)
})

test('an app tab follows its browser without taking over its references or replaying stale removals', async (t) => {
  const client = randomUUID(),
    first = randomUUID()
  const { chat, read, notify, writes, contexts, keys, bell, get, mount } = fixture(t, {
    client,
    early: true,
    restore(rows) {
      return {
        desktop: true,
        liveGroup: first,
        references: rows.filter((x) => x.ref.clip).map((x) => x.ref),
      }
    },
  })
  const refs = references(read())
    .filter((x) => x.ref.clip)
    .map((x) => x.ref)
  globalThis.location.search = '?pair=' + first
  chat.reconnect()
  assert.equal(writes.length, 0)
  mount()
  assert.deepEqual(
    writes.map((x) => x.route),
    ['desktop-ready', 'desktop-pair']
  )
  assert.deepEqual(writes[1].data, { client, selectionId: first })
  chat.peerMessage('mirror', { selectionId: first, refs })
  assert.deepEqual(keys(), ['intro', 'bell'])
  assert.equal(contexts().at(-1).selectionId, first)
  assert.equal(contexts().at(-1).content.length, 2)
  const previous = contexts()
    .at(-1)
    .content.map((x) => x.text)
  notify('accepted', { selectionId: first, count: 2, kind: 'selection' })
  await setImmediate()
  assert.deepEqual(writes.at(-1).data.peer, { client, selectionId: first })
  assert.equal(get('readState').textContent, '已附加 2 项')
  chat.reconnect()
  notify('removed', { previous, keys: ['clip/bell'] })
  assert.deepEqual(writes.at(-1).data, { client, selectionId: first, keys: ['clip/bell'] })
  const next = randomUUID()
  chat.peerMessage('mirror', { selectionId: next, refs: refs.slice(1) })
  notify('removed', { previous, keys: [] })
  assert.equal(writes.filter((w) => w.route === 'desktop-restrict').length, 1)
  assert.equal(contexts().at(-1).selectionId, next)
  assert.deepEqual(keys(), ['bell'])
  chat.peerMessage('mirror', {})
  assert.deepEqual(keys(), [])
  assert.deepEqual(contexts().at(-1).content, [])
  await chat.flushed()
  assert(!writes.some((x) => x.route === 'references'))
  chat.select(bell, { type: 'click' })
  await chat.flushed()
  assert.equal(writes.at(-1).route, 'references')
  assert.notEqual(writes.at(-1).data.selectionId, next)
})

test('a browser only shows attached after a matching host reply and ignores an older dismissal', async (t) => {
  const { chat, keys, intro, bell, get, writes } = fixture(t, {
    embedded: false,
    restore: () => ({ desktop: true }),
  })
  chat.select(intro, {})
  const old = chat.selectionId()
  assert.equal(get('readState').textContent, '网页已选 1 项')
  chat.peerMessage('mirror-ack', { selectionId: old, presentation: true })
  assert.equal(get('readState').textContent, '已附加 1 项')
  chat.select(bell, { shiftKey: true })
  const id = chat.selectionId()
  chat.peerMessage('restrict', { selectionId: old, keys: [] })
  assert.deepEqual(keys(), ['intro', 'bell'])
  chat.peerMessage('mirror-ack', { selectionId: old })
  assert.notEqual(get('readState').textContent, '已附加 2 项')
  chat.peerMessage('mirror-ack', { selectionId: id, presentation: true })
  assert.equal(get('readState').textContent, '已附加 2 项')
  chat.peerMessage('restrict', { selectionId: id, keys: ['clip/bell'] })
  assert.deepEqual(keys(), ['bell'])
  await chat.flushed()
  assert.notEqual(writes.at(-1).data.selectionId, id)
  assert.equal(writes.at(-1).data.refs.length, 1)
  chat.peerMessage('mirror-ack', {})
  assert.equal(get('readState').textContent, '网页已选 1 项')
})

test('a compatible text-only host cannot claim that composer chips are available', (t) => {
  const { chat, notify, contexts, get, intro } = fixture(t)
  notify('capabilities', { pin: false, context: true, fullscreen: true, presentation: false })
  chat.select(intro, {})
  notify('accepted', { kind: 'selection', selectionId: contexts().at(-1).selectionId, count: 1 })
  assert.equal(get('readState').textContent, '已同步 1 项')
  assert.match(get('readState').title, /可能不显示标签/)
})
test('pairing after the browser starts uses its latest selection and only follows after a click', async (t) => {
  const { chat, state, writes, get, mount } = fixture(t, { early: true })
  state.desktop = true
  mount()
  chat.reconnect()
  assert(get('linkSelection').hidden)
  chat.peerMessage('browser-selection', { available: true })
  assert(!get('linkSelection').hidden)
  assert(!writes.some((w) => w.route === 'desktop-pair'))
  state.liveGroup = randomUUID()
  await get('linkSelection').onclick()
  assert.equal(writes.at(-1).route, 'desktop-pair')
  assert.equal(writes.at(-1).data.selectionId, state.liveGroup)
  assert(get('linkSelection').hidden)
  chat.peerMessage('mirror', { ended: true })
  chat.peerMessage('browser-selection', { available: true })
  assert(!get('linkSelection').hidden)
})

function shot(state, area = 'cut') {
  return {
    ref: {
      capture: randomUUID(),
      project: state.id,
      version: state.version,
      revision: state.revision,
      area,
      width: 320,
      height: 160,
      leftPct: 15,
      rightPct: 40,
      topPct: 4,
      bottomPct: 87,
      at: 12,
    },
    data: '/9j/AAAAAP/Z',
  }
}
test('a new revision of a referenced asset retires its crop, unrelated bin updates keep it', async (t) => {
  const { chat, state, contexts, writes } = fixture(t)
  const asset = state.assets[0]
  const photo = shot(state, 'asset')
  chat.region(['asset/' + asset.id], [photo])
  const original = chat.selectionId()
  state.assets[1].revision++
  chat.select(undefined)
  assert.equal(chat.selectionId(), original)
  assert.equal(chat.images().length, 1)
  asset.revision++
  chat.select(undefined)
  await chat.flushed()
  assert.notEqual(chat.selectionId(), original)
  assert.equal(chat.images().length, 0)
  assert.equal(chat.references()[0].mediaRevision, 2)
  assert.equal(writes.at(-1).data.images, undefined)
  assert.equal(contexts().at(-1).images, undefined)
})
test('a manual subtitle edit drops the crop even if the same cue is still selected', async (t) => {
  const { chat, state, draft, data, contexts, writes } = fixture(t)
  const target = references(data).find((r) => r.ref.cue === 1)
  chat.region([target.key], [shot(state)])
  data.dirty = true
  data.draft = structuredClone(draft)
  data.draft.captions[0].text = 'input must not be forwarded as metadata'
  chat.select(undefined)
  await chat.flushed()
  assert.equal(chat.images().length, 0)
  assert.equal(chat.references()[0].unsaved, true)
  assert.equal(writes.at(-1).data.images, undefined)
  assert.equal(contexts().at(-1).images, undefined)
  assert(!JSON.stringify(contexts().at(-1)).includes('input must not'))
  const count = writes.length
  data.draft.captions[0].text += '!'
  chat.select(undefined)
  await chat.flushed()
  assert.equal(writes.length, count)
})
test('one mixed box is one group, deduplicated by occurrence, with preview pixels off the text path', async (t) => {
  const { chat, state, contexts, messages, writes, notify, get } = fixture(t)
  const photo = shot(state)
  chat.region(['clip/intro', 'clip/intro', 'clip/bell'], [photo])
  await chat.flushed()
  const selected = chat.selectionId(),
    last = contexts().at(-1)
  assert.equal(contexts().length, 1)
  assert.equal(last.content.length, 3)
  assert(!JSON.stringify(last.content).includes(photo.data))
  assert.deepEqual(last.images, chat.images())
  assert.deepEqual(writes.at(-1).data.images, chat.images())
  assert.equal(writes.at(-1).data.refs[2].capture, photo.ref.capture)
  assert.equal(get('cropBadge').hidden, false)
  assert.equal(get('cropBadge').children[0].src, 'data:image/jpeg;base64,' + photo.data)
  assert(!messages.some((x) => x.type === 'pin'))
  get('attachGroup').onclick()
  assert.deepEqual(messages.at(-1).images, chat.images())
  notify('pinned', {})
  chat.region(['clip/intro', 'clip/bell'], [photo])
  assert.notEqual(chat.selectionId(), selected)
  notify('removed', {
    keys: ['clip/bell'],
    previous: contexts()
      .at(-1)
      .content.map((x) => x.text),
  })
  await chat.flushed()
  assert.deepEqual(chat.images(), [])
  assert.equal(writes.at(-1).data.images, undefined)
  assert.equal(contexts().at(-1).images, undefined)
  assert.equal(get('cropBadge').hidden, true)
  assert.equal(get('cropBadge').children.length, 0)
  assert.equal(get('cropBadge').onclick, null)
  assert.equal(chat.references()[0].clip, 'bell')
})
test('additive marquees keep earlier references and do not post partial groups on rejection', async (t) => {
  const { chat, state, contexts, get } = fixture(t)
  chat.region(['clip/intro'])
  get('multiPick').onclick()
  chat.region(['clip/bell'], [shot(state)])
  get('multiPick').onclick()
  chat.region(['clip/bell'], [shot(state), shot(state), shot(state)], true)
  assert.equal(chat.references().length, 6)
  const before = chat.selectionId(),
    n = contexts().length
  assert.throws(() => chat.region([], [shot(state)], true), /最多/)
  assert.throws(() => chat.region(['clip/unknown']), /已变化/)
  assert.throws(() => chat.region([], [shot({ ...state, version: 3 })]), /变化/)
  assert.equal(chat.selectionId(), before)
  assert.equal(contexts().length, n)
  chat.disconnected()
  assert.equal(chat.images().length, 0)
  assert.deepEqual(
    chat.references().map((x) => x.clip),
    ['intro', 'bell']
  )
  state.version++
  chat.refresh()
  assert.deepEqual(chat.references(), [])
})
test('mirror bytes stay read-only and a host removal or a project switch releases them', async (t) => {
  const { chat, state, contexts, writes } = fixture(t)
  const { ref, data } = shot(state, 'review'),
    id = randomUUID()
  const packet = { selectionId: id, refs: [ref], images: [{ capture: ref.capture, data }] }
  chat.peerMessage('mirror', packet)
  assert.equal(chat.selectionId(), id)
  assert.deepEqual(contexts().at(-1).images, packet.images)
  assert(!writes.some((w) => w.route === 'references'))
  chat.peerMessage('mirror', { ended: true })
  assert.equal(chat.images().length, 0)
  chat.region([], [shot(state)])
  const first = state.id,
    selectionId = chat.selectionId()
  state.id = randomUUID()
  chat.refresh()
  await chat.flushed()
  assert.equal(writes.at(-1).route, 'release-references')
  assert.equal(writes.at(-1).id, first)
  assert.equal(writes.at(-1).data.selectionId, selectionId)
  assert.equal(chat.images().length, 0)
  assert.deepEqual(contexts().at(-1).content, [])
})
test('a restored picture cannot claim an edit target or pass extra fields', (t) => {
  const { chat, state } = fixture(t)
  const { ref, data } = shot(state)
  for (const fields of [
    { asset: 'main', clip: 'intro' },
    { note: 'x' },
    { width: 0 },
    { at: undefined },
    { leftPct: 46 },
    { height: 1601 },
    { unsaved: 'no' },
  ]) {
    assert.throws(() => chat.region([], [{ ref: { ...ref, ...fields }, data }]), /画面/)
  }
  assert.deepEqual(chat.images(), [])
})
