import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createCanvas } from '@napi-rs/canvas'
import { frameKeys, dragRect, hitKeys, titleTargets } from '../public/marquee.js'
import { intersect, rect, fit, percentages } from '../public/capture.js'
import { captureReferences, currentReferences } from '../lib/draft.js'
import {
  imageBlocks,
  referenceKey,
  references,
  cueKeys,
  maxCaptures,
  visibleFrame,
} from '../public/references.js'
import { installContext, decide } from '../public/context.js'
import { alignDecisions } from '../public/multitrack.js'
import { plan } from '../lib/edit.js'
import { verifyDecisions } from '../public/changes.js'
import { selectionHook } from '../lib/selection-hook.mjs'

test('the playhead and a screenshot name the displayed frame, including fractional time and the end', () => {
  assert.equal(visibleFrame(1.24, 24, 378), 29)
  assert.equal(visibleFrame(1.25, 24, 378), 30)
  assert.equal(visibleFrame(1.26, 24, 378), 30)
  assert.equal(visibleFrame(15.75, 24, 378), 377)
  assert.equal(visibleFrame(30 / (30000 / 1001) - 1e-10, 30000 / 1001), 30)
  assert.equal(visibleFrame(-0.02, 24), 0)
})
test('a two-way marquee clips to the scroll viewport, ignores edges and deduplicates V1/A1', () => {
  const box = dragRect({ x: 400, y: 280 }, { x: 125, y: 107 })
  assert.deepEqual(box, dragRect({ x: 125, y: 107 }, { x: 400, y: 280 }))
  const visible = rect(60, 50, 500, 300)
  const candidates = [
    { box: intersect(visible, rect(310, 360, 55, 40)), keys: ['clip/invisible'] },
    { box: rect(96, 88, 29, 44), keys: ['clip/edge'] },
    { box: rect(350, 60, 65, 60), keys: ['asset/flower'] },
    { box: rect(100, 200, 100, 40), keys: ['clip/s1'] },
    { box: rect(200, 200, 100, 40), keys: ['clip/s2'] },
    { box: rect(100, 245, 100, 30), keys: ['clip/s1'] },
    { box: rect(100, 245, 100, 30), keys: ['caption/5-35', 'caption/5-117'] },
  ]
  assert.deepEqual(hitKeys(box, candidates), [
    'asset/flower',
    'clip/s1',
    'clip/s2',
    'caption/5-35',
    'caption/5-117',
  ])
  assert.equal(dragRect({ x: 12, y: 13 }, { x: 12, y: 98 }).width, 1)
})
test('frame crops exclude bars, project PIP positions and do not assign unrelated audio', () => {
  const full = rect(0, 0, 1200, 800)
  const box = fit(full, 900, 1600)
  assert.deepEqual(box, rect(375, 0, 450, 800))
  assert.equal(intersect(box, rect(0, 0, 370, 500)), null)
  assert.deepEqual(fit(full, 1600, 1600, 'cover'), rect(0, -200, 1200, 1200))
  assert.deepEqual(percentages(intersect(box, rect(0, 200, 600, 1000)), box), {
    leftPct: 0,
    topPct: 25,
    rightPct: 50,
    bottomPct: 100,
  })
  const state = {
    assets: [
      {
        id: 'overlay',
        width: 400,
        height: 400,
        revision: 2,
        history: [{ revision: 1, width: 100, height: 200 }],
      },
    ],
    analysis: { meta: { fps: 25 } },
    published: { burn: true },
  }
  const output = {
    spans: [
      { at: 0, from: 30, to: 60 },
      { id: 'tail', at: 30, from: 90, to: 122 },
    ],
    captions: [{ id: 7, start: 0.4, end: 1.8 }],
    layers: [
      {
        id: 'small',
        track: 'v3',
        asset: 'overlay',
        fit: 'pip',
        x: 1,
        y: 0,
        scale: 0.5,
        at: 10,
        frames: 20,
        revision: 1,
      },
      { id: 'faded', track: 'v2', asset: 'overlay', at: 10, frames: 40, opacity: 0 },
      { id: 'voice', track: 'a3', at: 0, frames: 50 },
    ],
  }
  const data = { view: 'cut', state, output }
  assert.deepEqual(frameKeys(data, 9, box, box), ['clip/s0'])
  assert.deepEqual(frameKeys(data, 10, rect(407, 30, 40, 25), box), ['clip/s0'])
  assert.deepEqual(frameKeys(data, 10, rect(792, 32, 33, 96), box), ['clip/s0', 'clip/small'])
  assert.deepEqual(frameKeys(data, 29, box, box), ['clip/s0', 'clip/small', 'caption/7-10'])
  assert.deepEqual(frameKeys(data, 30, box, box), ['clip/tail', 'caption/7-10'])
  assert.deepEqual(frameKeys({ ...data, asset: 'overlay' }, 30, box, box), ['asset/overlay'])
  assert.deepEqual(frameKeys({ ...data, view: 'source' }, 30, box, box), ['asset/main'])
  state.analysis.reel = { shots: [{ pos: 15, count: 45, asset: 'second' }] }
  assert.deepEqual(frameKeys({ ...data, view: 'source' }, 30, box, box), ['asset/second'])
})
test('animated words use the title renderer and match only the visible caption occurrence', () => {
  const frame = rect(400, 40, 480, 720)
  const output = {
    storyboard: { style: 'captions', scenes: [] },
    captions: [
      { id: 5, start: 0, end: 1, text: 'Title' },
      { id: 5, start: 2, end: 4, text: 'Title' },
    ],
  }
  const canvas = createCanvas(4, 4)
  const words = titleTargets(output, 2.5, frame, 25, canvas)
  assert.deepEqual(hitKeys(rect(620, 600, 40, 32), words), ['caption/5-50'])
  assert.deepEqual(hitKeys(rect(400, 600, 32, 32), words), [])
  assert.deepEqual(hitKeys(frame, titleTargets(output, 1.5, frame, 25, canvas)), [])
  assert.deepEqual(hitKeys(frame, titleTargets(output, 4.04, frame, 25, canvas)), ['caption/5-50'])
})
function fixture() {
  const analysis = {
    meta: { duration: 12, fps: 25, rate: '25/1', width: 640, height: 360, audio: 'aac' },
    audio: { quiet: [], wave: [] },
    thumbs: [],
    cues: [
      { id: 1, start: 1, end: 2, text: 'First' },
      { id: 2, start: 4, end: 5, text: 'Discarded' },
      { id: 3, start: 7, end: 9, text: 'Other line' },
    ],
    retakes: [
      { type: 'retake', start: 4, end: 5, reason: 'Second take' },
      { type: 'retake', start: 7, end: 9, reason: 'Another take' },
    ],
  }
  const state = {
    id: randomUUID(),
    version: 2,
    revision: 3,
    status: 'ready',
    analysis,
    assets: [],
    name: 'test',
  }
  const options = { dedupe: true }
  state.edit = plan(analysis, options)
  return {
    state,
    draft: state.edit,
    options,
    dirty: false,
    selectionId: randomUUID(),
    frame: 0,
    blocked: false,
  }
}
function visual(data, area = 'cut') {
  const { id: project, version, revision } = data.state
  const capture = randomUUID()
  const canvas = createCanvas(48, 32),
    c = canvas.getContext('2d')
  c.fillStyle = 'orange'
  c.fillRect(5, 1, 25, 25)
  const jpeg = canvas.toBuffer('image/jpeg', 85).toString('base64')
  return {
    ref: {
      capture,
      project,
      version,
      revision,
      area,
      at: 23,
      width: 48,
      height: 32,
      leftPct: 15,
      topPct: 7.75,
      rightPct: 32,
      bottomPct: 90,
    },
    file: { capture, data: jpeg },
  }
}
test('live JPEG bytes must match the exact count, order, project, size, crop and frame', () => {
  const data = fixture()
  const { state } = data
  const { ref, file } = visual(data),
    other = visual(data, 'review')
  const job = { p: { version: 2 }, board: { revision: 3 } }
  const take = (refs, images) => captureReferences(job, state, { refs, version: 2, revision: 3 }, images)
  const main = references(data).find((row) => row.ref.track === 'v1').ref
  const input = [ref, main, other.ref]
  const group = take(input, [file, other.file])
  assert.deepEqual(group.refs, input)
  assert.deepEqual(group.images, [file, other.file])
  assert.equal(referenceKey(ref), 'capture/' + ref.capture)
  assert.deepEqual(
    imageBlocks(input, [file, other.file]),
    [file, other.file].map((f) => ({ type: 'image', mimeType: 'image/jpeg', data: f.data }))
  )
  assert.throws(() => take(input))
  assert.throws(() => take(input, [other.file, file]))
  assert.throws(() => take([ref, ref], [file, file]))
  assert.throws(() => take([main], [file]))
  assert.throws(() => take([ref], [{ ...file, data: 'iVBORw0KGgoAAAANSUhEUgAAA' }]))
  assert.throws(() => take([ref], [{ ...file, data: file.data + 'AA==' }]))
  assert.throws(() => take([ref], [{ ...file, path: '/private' }]))
  for (const bad of [
    { width: 49 },
    { height: 1 },
    { at: state.edit.frames },
    { at: undefined },
    { leftPct: 58 },
    { topPct: -1 },
    { area: 'external' },
    { project: randomUUID() },
    { revision: 5 },
    { file: 'secret' },
  ])
    assert.throws(() => take([{ ...ref, ...bad }], [file]))
  const tooMany = Array.from({ length: maxCaptures + 1 }, () => visual(data))
  assert.throws(() =>
    take(
      tooMany.map((x) => x.ref),
      tooMany.map((x) => x.file)
    )
  )
  job.chatContext = { ...group, updated: Date.now() }
  assert.deepEqual(currentReferences(job), input)
  const hook = selectionHook({
    ...job.chatContext,
    live: true,
    references: input,
    selectionId: data.selectionId,
  }).hookSpecificOutput.additionalContext
  assert(hook.includes(ref.capture))
  assert.doesNotMatch(hook, /base64|data:|\/9j\/|leftPct|\.mp4|test\.jpg/)
  job.chatContext.images = []
  assert.deepEqual(currentReferences(job), [main])
})
test('WebMCP returns one image per crop, never image data in text or an implicit editing grant', async (t) => {
  const tools = new Map(),
    old = globalThis.document
  globalThis.document = { modelContext: { registerTool: (tool) => tools.set(tool.name, tool) } }
  t.after(() => {
    if (old === undefined) delete globalThis.document
    else globalThis.document = old
  })
  const data = fixture()
  const { ref, file } = visual(data)
  data.references = [ref]
  data.images = [file]
  const bridge = installContext(
    () => data,
    () => {
      throw Error('unexpected edit')
    }
  )
  const call = () => tools.get('cocut_selection').execute({ selectionId: data.selectionId })
  let result = await call()
  assert.equal(result.content.length, 2)
  assert.deepEqual(result.content[1], { type: 'image', mimeType: 'image/jpeg', data: file.data })
  assert(!result.content[0].text.includes(file.data))
  assert.equal(JSON.parse(result.content[0].text).previewKey, undefined)
  assert.equal(bridge.selection({}).images, undefined)
  const clip = references(data).find((r) => r.ref.track === 'v1')
  data.references = [clip.ref, ref]
  assert(JSON.parse((await call()).content[0].text).previewKey)
  data.references = [clip.ref]
  assert.equal((await call()).content.length, 1)
  data.references = [ref]
  data.images = []
  assert.equal((await call()).isError, true)
})
test('discarded text links only to its exact original cue and matching cut, with an undoable restore', async () => {
  const data = fixture()
  const rows = references(data)
  const keys = cueKeys(2, rows)
  assert.deepEqual(keys, ['source-caption/2', 'decision/retake-100-125'])
  assert.deepEqual(cueKeys(1, rows), ['caption/1-25'])
  data.references = keys.map((key) => rows.find((x) => x.key === key).ref)
  const { version, revision } = data.state
  assert.deepEqual(
    captureReferences({ p: { version } }, data.state, { version, revision, refs: data.references }).refs,
    data.references
  )
  const bridge = installContext(
    () => data,
    async (change, at, check) => {
      check()
      assert.equal(at, 100)
      data.options = { ...data.options, ...change.settings }
      data.draft = plan(data.state.analysis, data.options)
      data.dirty = true
      data.references = references(data)
        .filter((x) => keys.includes(x.key))
        .map((x) => x.ref)
    }
  )
  const s = bridge.selection({})
  assert.deepEqual(s.originalCaptions, [
    { cue: 2, from: 100, frames: 25, text: 'Discarded', editable: false },
  ])
  assert.equal(s.captions, undefined)
  assert.equal(s.decisions.length, 1)
  assert.equal(s.decisions[0].editable, true)
  assert(!JSON.stringify(s).includes('Other line'))
  const id = s.decisions[0].id
  await assert.rejects(
    bridge.preview({
      previewKey: s.previewKey,
      decisions: [{ id, remove: false }],
      captions: [{ cue: 2, text: 'bad' }],
    }),
    /单独/
  )
  const changed = await bridge.preview({
    previewKey: bridge.selection({}).previewKey,
    decisions: [{ id, remove: false }],
  })
  assert.equal(changed.frames, 250)
  assert.equal(changed.decisions[0].removed, false)
  assert.equal(data.draft.captions.length, 2)
  assert.equal(data.state.edit.frames, 225)
})
test('restore a whole discarded sentence while retaining both selected pause trims', () => {
  const {
    state: { analysis },
  } = fixture()
  analysis.retakes = [{ type: 'retake', cue: 2, start: 3.76, end: 5.24, reason: 'second take' }]
  analysis.audio.quiet = [
    { start: 2.3, end: 4 },
    { start: 5, end: 6.7 },
  ]
  const before = plan(analysis, { dedupe: true })
  const id = before.proposals.find((p) => p.type === 'retake').id
  const changes = [{ id, remove: false }]
  const opts = { dedupe: true, restore: [id] }
  const after = plan(analysis, opts)
  assert.equal(after.frames - before.frames, 33)
  assert.deepEqual(
    after.captions.map((c) => c.id),
    [1, 2, 3]
  )
  assert.ok(!after.spans.some((s) => s.from <= 94 && s.to >= 131))
  verifyDecisions(analysis, after, changes)
  assert.throws(() => verifyDecisions(analysis, before, changes), /受保护/)
  const conflict = plan(analysis, { ...opts, cuts: [{ start: 3.7, end: 3.94 }] })
  assert.throws(() => verifyDecisions(analysis, conflict, changes), /重叠/)
  assert.throws(() => verifyDecisions(analysis, { ...after, captions: before.captions }, changes), /重叠/)
  const missing = { ...after, spans: after.spans.map((s) => (s.from === 96 ? { ...s, from: 101 } : s)) }
  assert.throws(() => verifyDecisions(analysis, missing, changes), /重叠/)
})
test('automatic decisions respect protected cuts, pending retakes and connected assets', () => {
  const data = fixture()
  data.options = { dedupe: false, cuts: [{ start: 2.2, end: 3.1 }], protect: [{ start: 2.4, end: 3 }] }
  data.draft = plan(data.state.analysis, data.options)
  const candidates = references(data).filter((r) => r.ref.decision)
  const id = 'retake-100-125'
  const locked = candidates.find((r) => r.ref.decision.startsWith('custom'))
  data.references = [locked.ref, candidates.find((r) => r.ref.decision === id).ref]
  assert.throws(() => decide(data, [{ id: 'retake-175-225', remove: true }]), /只能/)
  assert.throws(() => decide(data, [{ id: locked.ref.decision, remove: true }]), /只能/)
  assert.throws(
    () =>
      decide(data, [
        { id, remove: true },
        { id, remove: true },
      ]),
    /只能/
  )
  const { settings } = decide(data, [{ id, remove: true }])
  const next = plan(data.state.analysis, { ...data.options, ...settings })
  assert.deepEqual(
    next.captions.map((c) => c.id),
    [1, 3]
  )
  const extras = [
    { track: 'a3', id: 'bell', at: 155, from: 0, frames: 10, follow: true },
    { track: 'a2', id: 'bed', at: 0, from: 0, frames: 300 },
  ]
  const before = { ...data.draft, layers: extras }
  assert.deepEqual(alignDecisions(before, next), [
    { ...extras[0], at: 130 },
    { ...extras[1], frames: 275 },
  ])
  assert.throws(() => alignDecisions({ ...before, layers: [{ ...extras[0], at: 117 }] }, next), /连接帧/)
  assert.equal(extras[0].at, 155)
})
