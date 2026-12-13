import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { editCaption } from '../public/changes.js'
import { installContext } from '../public/context.js'
import { references } from '../public/references.js'
import { resolveLayers, primarySpans } from '../public/multitrack.js'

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
    selectionId: randomUUID(),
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
      .map((r) => r.ref)
      .concat(data.crops || []),
  })
  const history = []
  installContext(read, async (next, at, check) => {
    const spans = next.primary ? primarySpans(next.primary, 24) : data.draft.spans
    const frames = next.primary ? spans.reduce((n, x) => n + x.to - x.from, 0) : data.draft.frames
    const layers = resolveLayers(next.layers || data.draft.layers, assets, frames, 24)
    before?.()
    check()
    history.push(data.draft)
    data.options = structuredClone({ ...data.options, layers })
    for (const { cue, text } of next.captions) editCaption(data.options, cue, text)
    const captions = data.draft.captions?.map((c) => ({ ...c, text: data.options.edits?.[c.id] ?? c.text }))
    data.draft = { ...data.draft, spans, frames, layers, captions }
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
  const bin = await select()
  assert.equal(bin.bin[0].asset, data.state.assets[1].id)
  assert.ok(bin.previewKey)
  assert.deepEqual(bin.editable, [])
  await assert.rejects(submit(bin.previewKey, change), /只能调整/)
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

function subtitleSession(t) {
  const q = session(t)
  q.data.draft.captions = [
    { id: 2, start: 2, end: 4, text: 'A river runs' },
    { id: 3, start: 5, end: 6.5, text: 'unselected transcript' },
    { id: 4, start: 7, end: 8, text: 'Look closer' },
    { id: 4, start: 10, end: 11, text: 'Look closer' },
  ]
  q.data.options.art = [
    { cue: 2, kind: 'emphasis', highlight: 'runs' },
    { cue: 4, kind: 'emphasis', title: 'Look closer', highlight: 'closer' },
  ]
  const preview = async (fields) =>
    q.call('preview', { previewKey: (await q.select()).previewKey, ...fields })
  return { ...q, preview }
}

test('selected subtitle text and a sound change form one reversible preview with no transcript dump', async (t) => {
  const { pick, select, call, preview, data, history, tools } = subtitleSession(t)
  assert.deepEqual(tools.get('cocut_preview').inputSchema.required, ['previewKey'])
  assert.equal((await select()).captions, undefined)
  pick(['caption/2-48', 'clip/bell'])
  const selection = await select()
  assert.deepEqual(selection.captions, [
    { cue: 2, at: 48, frames: 48, text: 'A river runs', editable: true },
  ])
  assert.doesNotMatch(JSON.stringify(selection), /private|unselected|Look closer/)
  assert.doesNotMatch(JSON.stringify(await call('timeline')), /A river|private|unselected|Look closer/)
  const result = await preview({
    captions: [{ cue: 2, text: '  A river   flows.  ' }],
    adjust: [{ id: 'bell', at: 65, gain: 0.35 }],
  })
  assert.deepEqual(result.captions, [
    { cue: 2, at: 48, frames: 48, text: 'A river flows.', editable: true },
  ])
  assert.deepEqual(
    result.changed.map((c) => [c.id, c.at, c.gain]),
    [['bell', 65, 0.35]]
  )
  assert.equal(data.options.art[0].highlight, undefined)
  assert.equal(data.options.edits[1], 'private correction')
  assert.equal(data.options.edits[2], 'A river flows.')
  assert.equal(data.frame, 72)
  assert.equal(history.length, 1)
  assert.equal(history[0].captions[0].text, 'A river runs')
  assert.equal(history[0].layers[1].at, 291)
  assert.deepEqual(history[0].captions.slice(1), data.draft.captions.slice(1))
  assert.ok((await select()).references.every((r) => r.unsaved))
  assert.doesNotMatch(JSON.stringify(result), /unselected|Look closer/)
})

test('a repeated cue stays read-only until all its visible occurrences are attached', async (t) => {
  const { pick, select, preview, history, data } = subtitleSession(t)
  const correction = { cue: 4, text: 'Look here' }
  pick(['caption/4-168'])
  const one = await select()
  assert.equal(one.previewKey, undefined)
  assert.deepEqual(one.captions, [{ cue: 4, at: 168, frames: 24, text: 'Look closer', editable: false }])
  pick(['clip/intro', 'caption/4-240'])
  await assert.rejects(
    preview({ captions: [correction], adjust: [{ id: 'intro', opacity: 0.5 }] }),
    /全部副本/
  )
  assert.equal(history.length, 0)
  pick(['caption/4-240', 'caption/4-168'])
  assert.ok((await select()).captions.every((c) => c.editable))
  const reply = await preview({ captions: [correction] })
  assert.deepEqual(
    reply.captions.map((c) => [c.cue, c.at, c.text]),
    [
      [4, 168, 'Look here'],
      [4, 240, 'Look here'],
    ]
  )
  assert.equal(history.length, 1)
  assert.equal(data.options.art[1].highlight, 'closer')
  assert.deepEqual(reply.changed, [])
  assert.equal(data.draft.captions[1].text, 'unselected transcript')
})

test('subtitle previews reject a stale text, invalid input or an unrelated edit atomically', async (t) => {
  const { pick, select, call, preview, history, data, before } = subtitleSession(t)
  pick(['caption/2-48', 'clip/intro'])
  const edit = { cue: 2, text: 'River.' }
  for (const captions of [
    [null],
    [],
    {},
    'wrong',
    [{ ...edit, cue: 3 }],
    [{ ...edit, cue: '2' }],
    [edit, edit],
    [{ ...edit, time: 12 }],
    [{ ...edit, asset: 'other' }],
    ...['', '  ', 'two\nlines', 'one\rline', 'abc\u2028def', 'a\u0000b', 'x'.repeat(1001), 12].map(
      (text) => [{ ...edit, text }]
    ),
  ])
    await assert.rejects(preview({ captions, adjust: [{ id: 'intro', frames: 54 }] }))
  await assert.rejects(preview({ captions: [{ cue: 2, text: 'A river runs' }] }), /没有变化/)
  await assert.rejects(preview({ captions: [edit], submit: true }))
  const { previewKey } = await select()
  data.draft.captions[0].text = 'Edited by hand'
  await assert.rejects(call('preview', { previewKey, captions: [edit] }), /cocut_selection/)
  before(() => pick(['clip/intro']))
  await assert.rejects(preview({ captions: [edit] }), /cocut_selection/)
  assert.equal(history.length, 0)
  assert.equal(data.options.edits[2], undefined)
  assert.equal(data.draft.layers[0].frames, 78)
})

function mainSession(t) {
  const q = session(t)
  q.data.draft.spans = primarySpans(
    [
      { id: 's0', from: 10, to: 196 },
      { id: 's1', from: 200, to: 392 },
    ],
    24
  )
  q.data.draft.layers[1].follow = true
  q.pick(['clip/s0', 'clip/s1'])
  return {
    ...q,
    preview: async (fields) => q.call('preview', { previewKey: (await q.select()).previewKey, ...fields }),
  }
}

function attachCrops(data, ...crops) {
  data.crops = crops.map(([area, at]) => ({ capture: randomUUID(), area, at }))
  data.images = data.crops.map(({ capture }) => ({ capture, data: 'cGl4ZWxz' }))
}

test('a picture-in-picture preview stays on the picked frame, even if the playhead moved', async (t) => {
  const { data, preview, pick } = mainSession(t)
  pick(['clip/s0', 'clip/intro'])
  attachCrops(data, ['cut', 10], ['cut', 30], ['review', 80])
  data.frame = 99
  await preview({
    adjust: [{ id: 'intro', fit: 'pip', scale: 0.38, x: 0.93, y: 0.14 }],
    primary: [{ id: 's0', gain: 0.8 }],
  })
  assert.equal(data.frame, 30)
})

test('move and slip a cropped overlay to follow the same image, clamping to the visible part', async (t) => {
  const { data, preview, pick } = mainSession(t)
  pick(['clip/intro'])
  attachCrops(data, ['cut', 30])
  await preview({ adjust: [{ id: 'intro', at: 50, from: 8 }] })
  assert.equal(data.frame, 72)
  attachCrops(data, ['cut', 72])
  await preview({ adjust: [{ id: 'intro', frames: 12 }] })
  assert.equal(data.frame, 61)
})

test('follow the cropped V1 source frame through earlier and local ripple trims', async (t) => {
  const { data, preview } = mainSession(t)
  attachCrops(data, ['cut', 204])
  await preview({
    primary: [
      { id: 's0', trimEnd: 6 },
      { id: 's1', trimStart: 2 },
    ],
  })
  assert.equal(data.frame, 196)
  attachCrops(data, ['cut', 1])
  await preview({ primary: [{ id: 's0', trimStart: 7 }] })
  assert.equal(data.frame, 0)
})

test('unrelated output crops, source and inspector shots leave preview focus on the edit', async (t) => {
  const { data, preview } = mainSession(t)
  attachCrops(data, ['cut', 20], ['source', 300], ['review', 300])
  await preview({ primary: [{ id: 's1', gain: 0.76 }] })
  assert.equal(data.frame, 186)
})

test('a live selection supports two V1 trims, a linked audio change and a new bin placement in one step', async (t) => {
  const { data, history, preview, pick, select } = mainSession(t)
  const asset = data.state.assets[0].id
  pick(['clip/s0', 'clip/s1', 'asset/' + asset])
  const before = await select()
  assert.deepEqual(
    before.primary.map((c) => [c.id, c.from, c.at, c.frames]),
    [
      ['s0', 10, 0, 186],
      ['s1', 200, 186, 192],
    ]
  )
  assert.deepEqual(before.bin[0].tracks, ['v2', 'v3'])
  const after = await preview({
    primary: [
      { id: 's0', trimEnd: 6 },
      { id: 's1', trimStart: 2, gain: 0.65 },
    ],
    place: [{ asset, track: 'v3', at: 72, from: 20, frames: 24 }],
  })
  assert.equal(after.frames, 370)
  assert.equal(history.length, 1)
  assert.equal(after.dirty, true)
  assert.deepEqual(
    after.primary.map((c) => [c.at, c.from, c.frames, c.gain]),
    [
      [0, 10, 180, 1],
      [180, 202, 190, 0.65],
    ]
  )
  assert.equal(after.changed[0].id, 'bell')
  assert.equal(after.changed[0].at, 283)
  assert.equal(after.changed[1].track, 'v3')
  assert.equal(after.changed[1].frames, 24)
  assert.equal(data.draft.layers[2].at, 130)
  assert.equal(history[0].layers.length, 3)
  assert.equal(history[0].frames, 378)
})

test('main cuts protect unselected clips and attached layers, and older identifiers cannot target a different group', async (t) => {
  const { data, pick, select, call, preview, history } = mainSession(t)
  const asset = data.state.assets[0].id
  pick(['clip/s1', 'asset/' + asset])
  const before = await select()
  data.selectionId = randomUUID()
  await assert.rejects(call('selection', { selectionId: before.selectionId }), /引用已经变化/)
  await assert.rejects(
    call('preview', { previewKey: before.previewKey, primary: [{ id: 's1', trimStart: 1 }] }),
    /已变化/
  )
  for (const edit of [
    { id: 's0', trimEnd: 5 },
    { id: 's1', trimEnd: 192 },
    { id: 's1', trimStart: -1 },
    { id: 's1', gain: 4 },
    { id: 's1', gain: 1 },
    { id: 's1', from: 1 },
    { id: 's1', trimStart: 0.1 },
    { id: 's1', trimStart: 110 },
  ])
    await assert.rejects(preview({ primary: [edit] }))
  await assert.rejects(
    preview({
      primary: [
        { id: 's1', gain: 0.8 },
        { id: 's1', trimEnd: 2 },
      ],
    })
  )
  for (const item of [
    { track: 'a2' },
    { asset: randomUUID() },
    { frames: 0 },
    { at: 355 },
    { from: 470 },
    { at: 1.1 },
    { id: 'x' },
    { track: 'v2', at: 32 },
  ])
    await assert.rejects(
      preview({
        primary: [{ id: 's1', gain: 0.3 }],
        place: [{ asset, track: 'v3', at: 16, frames: 36, ...item }],
      })
    )
  assert.equal(history.length, 0)
  assert.equal(data.dirty, false)
})

test('preview resizes only selected pictures, validates layout and keeps audio lanes intact', async (t) => {
  const { select, submit, pick, history, data, call } = session(t)
  const supported = await select()
  await submit(supported.previewKey, [{ id: 'intro', fit: 'pip', x: 0.17, y: 0.22, scale: 0.44 }])
  const active = await select()
  const pip = active.editable.find((c) => c.id === 'intro')
  assert.deepEqual([pip.fit, pip.x, pip.y, pip.scale], ['pip', 0.17, 0.22, 0.44])
  for (const edit of [
    { id: 'intro', x: 2 },
    { id: 'intro', scale: 0.08 },
    { id: 'intro', fit: 'invalid' },
    { id: 'bell', fit: 'pip' },
    { id: 'intro', fit: 'cover', y: 0.8 },
  ])
    await assert.rejects(submit((await select()).previewKey, [edit]))
  assert.equal(history.length, 1)
  const asset = data.state.assets[0].id
  pick(['asset/' + asset])
  const placed = await call('preview', {
    previewKey: (await select()).previewKey,
    place: [{ asset, track: 'v3', at: 4, frames: 50, fit: 'pip', x: 0.9, y: 0.1, scale: 0.25 }],
  })
  assert.equal(placed.changed.at(-1).scale, 0.25)
  assert.equal(placed.changed.at(-1).track, 'v3')
  assert.equal(data.draft.layers[1].gain, 0.58)
})
