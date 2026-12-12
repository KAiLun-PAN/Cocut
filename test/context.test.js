import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { installContext } from '../public/context.js'
import { references } from '../public/references.js'
import { resolveLayers } from '../public/multitrack.js'

function session(t) {
  const tools = new Map()
  const original = globalThis.document
  globalThis.document = { modelContext: { registerTool: (tool) => tools.set(tool.name, tool) } }
  t.after(() => {
    if (original === undefined) delete globalThis.document
    else globalThis.document = original
  })
  const assets = ['video', 'audio', 'audio'].map((kind, i) => ({
    kind,
    audio: kind === 'audio',
    id: randomUUID(),
    name: 'item' + i,
    revision: 1,
    status: 'ready',
    duration: 20,
    path: '/private/source.mov',
  }))
  const state = {
    id: randomUUID(),
    version: 1,
    revision: 0,
    status: 'ready',
    name: 'talk',
    assets,
    analysis: { meta: { fps: 24, rate: '24/1' } },
  }
  const layers = [
    { id: 'intro', track: 'v2', asset: assets[0].id, at: 0, from: 0, frames: 78, revision: 1 },
    { id: 'bell', track: 'a3', asset: assets[1].id, at: 291, from: 0, frames: 42, revision: 1, gain: 0.58 },
    { id: 'second', track: 'a3', asset: assets[2].id, at: 130, from: 0, frames: 50, revision: 1 },
  ]
  const data = {
    state,
    options: { layers, edits: { 1: 'private correction' } },
    frame: 0,
    draft: { frames: 378, rate: '24/1', spans: [], layers },
    dirty: false,
    blocked: false,
  }
  let pick = ['clip/intro', 'clip/bell'],
    before
  const read = () => ({
    ...data,
    references: references(data)
      .filter((r) => pick.includes(r.key))
      .map((r) => r.ref),
  })
  const history = []
  installContext(read, async (next, at, check) => {
    const layers = resolveLayers(next, assets, 378, 24)
    before?.()
    check()
    history.push(data.draft)
    data.draft = { ...data.draft, layers }
    data.options = { ...data.options, layers }
    data.dirty = true
    data.frame = at
  })
  const call = async (name, args) => {
    const result = await tools.get('cocut_' + name).execute(args)
    if (result.isError) throw Error(result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  const select = () => call('selection')
  const submit = (previewKey, adjust, more) => call('preview', { previewKey, adjust, ...more })
  return {
    data,
    select,
    submit,
    tools,
    history,
    call,
    pick: (keys) => (pick = keys),
    before: (cb) => (before = cb),
  }
}

test('WebMCP edits only attached placements together without leaking source or stored draft text', async (t) => {
  const { select, submit, history, tools, call, data } = session(t)
  assert.equal(tools.get('cocut_selection').annotations.readOnlyHint, true)
  assert.equal(tools.get('cocut_timeline').annotations.readOnlyHint, true)
  assert.equal(tools.get('cocut_preview').annotations.readOnlyHint, false)
  const s = await select()
  assert.equal(s.editable.length, 2)
  assert.doesNotMatch(JSON.stringify([s, await call('timeline')]), /private/)
  const edits = [
    { id: 'intro', frames: 60, opacity: 0.8 },
    { id: 'bell', at: 48, gain: 0.43 },
  ]
  const response = await submit(s.previewKey, edits)
  assert.equal(response.dirty, true)
  assert.deepEqual(
    response.changed.map((c) => [c.id, c.at, c.frames]),
    [
      ['intro', 0, 60],
      ['bell', 48, 42],
    ]
  )
  assert.equal(data.frame, 0)
  assert.equal(data.state.version, 1)
  assert.equal(history.length, 1)
  assert.equal(history[0].layers[0].frames, 78)
  assert.equal(history[0].layers[1].at, 291)
  await assert.rejects(submit(s.previewKey, edits), /cocut_selection/)
  assert.equal(history.length, 1)
  const next = await select()
  assert.notEqual(next.previewKey, s.previewKey)
  assert.deepEqual(
    next.references.map((r) => [r.at, r.unsaved]),
    [
      [0, true],
      [48, true],
    ]
  )
  assert.equal(next.editable[1].gain, 0.43)
})

test('a browser ticket expires on selection, draft, material or project changes, including mid-preview', async (t) => {
  const { select, submit, pick, before, data, history } = session(t)
  const change = [{ id: 'bell', at: 66 }]
  const tryOld = async (fn) => {
    const { previewKey } = await select()
    assert.ok(previewKey)
    fn()
    await assert.rejects(submit(previewKey, change), /cocut_selection/)
  }
  await tryOld(() => pick(['clip/bell']))
  await tryOld(() => data.state.version++)
  await tryOld(() => data.state.revision++)
  await tryOld(() => (data.draft = structuredClone(data.draft)))
  await tryOld(() => (data.options.edits[1] = 'local typing'))
  await tryOld(() => (data.state.assets[1].status = 'generating'))
  assert.equal((await select()).previewKey, undefined)
  data.state.assets[1].status = 'ready'
  before(() => pick([]))
  await tryOld(() => {})
  data.state.selection = { asset: data.state.assets[1].id, clip: 'bell' }
  assert.equal((await select()).previewKey, undefined)
  pick(['asset/' + data.state.assets[1].id])
  assert.equal((await select()).previewKey, undefined)
  pick(['clip/bell'])
  data.blocked = true
  assert.equal((await select()).previewKey, undefined)
  assert.equal(history.length, 0)
})

test('WebMCP rejects wrong fields, unreferenced targets, invalid ranges and overlapping layers atomically', async (t) => {
  const { select, submit, history, data } = session(t)
  for (const wrong of [
    { id: 'second', at: 15 },
    { id: 'intro', gain: 1 },
    { id: 'bell', opacity: 0 },
    { id: 'bell', gain: 2.1 },
    { id: 'intro', opacity: -0.1 },
    { id: 'bell', track: 'a2' },
    { id: 'bell', asset: randomUUID() },
    { id: 'bell', revision: 2 },
    { id: 'bell', from: 460 },
    { id: 'bell', at: 340 },
    { id: 'bell', at: 112 },
    { id: 'bell', frames: 0 },
    { id: 'bell', from: 1.5 },
    { id: 'bell', at: -1 },
    { id: 'bell' },
    { id: 'intro', at: 0 },
  ]) {
    const { previewKey } = await select()
    await assert.rejects(submit(previewKey, [{ id: 'intro', frames: 62 }, wrong]))
  }
  const { previewKey } = await select()
  await assert.rejects(submit(previewKey, [{ id: 'bell', at: 66 }], { export: true }))
  assert.equal(history.length, 0)
  assert.equal(data.dirty, false)
  assert.equal(data.draft.layers[0].frames, 78)
})
