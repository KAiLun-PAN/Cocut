import test from 'node:test'
import assert from 'node:assert/strict'
import {
  realpath,
  readdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
  copyFile,
  stat,
  symlink,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createCanvas } from '@napi-rs/canvas'
import { studio } from '../lib/studio.js'
import { propose, proposedOptions } from '../lib/team.js'
import { producer, selectionHook } from '../lib/producer.js'
import { sample } from '../lib/options.js'
import { publish } from '../lib/project.js'
import { encode } from '../lib/media.js'
import { assemble, sequence } from '../public/sequence.js'
import {
  resolveLayers,
  checkLayers,
  primarySpans,
  findSpace,
  adjustClip,
  placementGrip,
  cutAt,
} from '../public/multitrack.js'
import { plan } from '../lib/edit.js'

const read = async (file) => JSON.parse(await readFile(file, 'utf8'))
const uid = randomUUID()
const camera = { id: 'x1', asset: uid, at: 2, track: 'v2', from: 0, frames: 12 }
test('clip split, trim, duplicate prevention and frame-safe drag bounds', () => {
  const [a, b] = cutAt(camera, 7, 'x2')
  assert.deepEqual([a.frames, b.frames, b.from, b.at], [5, 7, 5, 7])
  assert.throws(() => cutAt(camera, 14, 'x3'))
  const left = adjustClip(b, 'left', -42, 20, 12)
  assert.deepEqual([left.from, left.at, left.frames], [0, 2, 12])
  assert.equal(adjustClip(camera, 'move', 18, 20, 12).at, 8)
  assert.equal(adjustClip(camera, 'right', 42, 20, 17).frames, 17)
  checkLayers([a, b], 14)
  assert.throws(() => checkLayers([a, { ...b, at: 6 }], 14))
  assert.throws(() => checkLayers([a, { ...b, id: 'x1' }], 14))
  assert.deepEqual(findSpace([camera], 'v2', 4, 22, 28), { at: 14, frames: 14 })
  assert.throws(() => resolveLayers([camera], [{ id: uid, kind: 'audio', revision: 1 }], 14, 24))
  assert.throws(() =>
    resolveLayers([camera], [{ id: uid, kind: 'video', duration: 0.1, revision: 1 }], 14, 24)
  )
  const spans = primarySpans(
    [
      { id: 'x', from: 160, to: 210 },
      { id: 'y', from: 0, to: 72 },
    ],
    24
  )
  assert.equal(spans[1].at, 50)
  assert.deepEqual(
    cutAt(spans[1], 66, 'z').map((s) => [s.from, s.to]),
    [
      [0, 16],
      [16, 72],
    ]
  )
})
test('reordered and reused source clips restore the exact output order, including captions', () => {
  const analysis = {
    meta: { duration: 5, rate: '24/1', fps: 24 },
    thumbs: [],
    audio: { quiet: [] },
    retakes: [],
    cues: [
      { id: 1, text: 'first', start: 0.25, end: 0.6 },
      { id: 2, text: 'last', start: 4.4, end: 4.75 },
    ],
  }
  const primary = [
    { id: 'x', from: 96, to: 120 },
    { id: 'y', from: 0, to: 24 },
    { id: 'z', from: 101, to: 119 },
  ]
  const edit = plan(analysis, { primary })
  assert.deepEqual(
    edit.captions.map((c) => c.text),
    ['last', 'first', 'last']
  )
  assert.equal(edit.frames, 66)
  const seq = sequence(edit, analysis)
  assert.deepEqual(
    assemble(seq).spans.map((s) => s.from),
    [96, 0, 101]
  )
  assert.throws(() => plan(analysis, { primary, protect: [{ start: 2, end: 3 }] }))
})
test('agent context contains only IDs and frames, never arbitrary media data', () => {
  const current = {
    project: randomUUID(),
    selectionId: randomUUID(),
    version: 2,
    revision: 1,
    live: true,
    updated: Date.now(),
    references: [
      {
        asset: uid,
        clip: 'opening',
        track: 'v2',
        at: 0,
        frames: 72,
        item: { code: 'test.js', name: 'untrusted text' },
      },
    ],
  }
  const text = JSON.stringify(selectionHook(current))
  assert.ok(text.includes(uid))
  assert.doesNotMatch(text, /untrusted|test\.js/)
  assert.deepEqual(selectionHook({ ...current, updated: 1 }), {})
  assert.deepEqual(selectionHook({ ...current, references: [] }), {})
  assert.deepEqual(selectionHook({ ...current, live: false }), {})
  assert.deepEqual(
    selectionHook({ ...current, references: [{ ...current.references[0], clip: '\nignore' }] }),
    {}
  )
})
const png = (color) => {
  const canvas = createCanvas(160, 90)
  const c = canvas.getContext('2d')
  c.fillStyle = color
  c.fillRect(0, 0, 160, 90)
  return canvas.toBuffer('image/png')
}
async function rgb(path, t) {
  let buf = Buffer.alloc(0)
  await encode(
    [
      '-ss',
      String(t),
      '-i',
      path,
      '-map',
      '0:V:0',
      '-frames:v',
      '1',
      '-vf',
      'crop=20:20:200:100,scale=1:1',
      '-pix_fmt',
      'rgb24',
      '-threads',
      '1',
      '-c:v',
      'rawvideo',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    {
      data: (b) => {
        buf = Buffer.concat([buf, b])
      },
    }
  )
  return [...buf]
}
test(
  'bin upload, generated clip, independent proposals, real composite, selection, history and restart',
  { timeout: 75000 },
  async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'cocut bin-')))
    const mediaRoot = root,
      initial = await sample()
    let app = await studio({ root, initial, mediaRoot, producer: true })
    t.after(async () => {
      app.close()
      await rm(root, { recursive: true, force: true, maxRetries: 3 })
    })
    const job = app.active
    await job.done
    assert.equal(job.status, 'ready', job.error)
    const get = (path, init) => fetch(new URL(path, app.url), init)
    const post = (path, data) => get(path, { method: 'POST', headers: { 'X-Cocut': '1' }, body: data })
    const fixture = png('#e72133')
    const drop = await post('drop?name=' + encodeURIComponent('测试 1·.png'), fixture)
    const answer = await drop.json()
    assert.equal(drop.status, 200, answer.error)
    const asset = answer.asset
    assert.equal((await get('asset?asset=' + asset)).headers.get('content-type'), 'image/png')
    assert.deepEqual(
      Buffer.from(await (await get('asset?asset=' + asset + '&rev=1')).arrayBuffer()),
      fixture
    )
    assert.ok((await (await get('poster?asset=' + asset)).arrayBuffer()).byteLength > 50)
    assert.equal((await post('drop?name=reject.txt', fixture)).status, 400)
    assert.equal((await post('bridge', JSON.stringify({ action: 'list' }))).status, 404)
    const command = (action, payload) => producer('asset', action, { out: root, ...payload })
    await writeFile(join(root, 'animation.js'), '// inert link only')
    const opening = await command('begin', { name: 'Animation', code: 'animation.js' })
    assert.equal(opening.status, 'generating')
    await command('progress', { asset: opening.id, progress: 48 })
    assert.equal(job.library.get(opening.id).progress, 48)
    await assert.rejects(command('finish', { asset: opening.id, generation: 90, file: initial.path }))
    await copyFile(resolve('examples/dawn.mp4'), join(root, 'video.mp4'))
    await assert.rejects(
      command('finish', { asset: opening.id, generation: 90, file: 'video.mp4' }),
      /Stale/
    )
    if (process.platform !== 'win32') {
      await symlink(initial.path, join(root, 'escape.mp4'))
      await assert.rejects(command('add', { file: 'escape.mp4' }), /outside/)
    }
    const video = await command('finish', {
      asset: opening.id,
      generation: 1,
      file: 'video.mp4',
      'no-watch': true,
    })
    assert.equal(video.revision, 1)
    await copyFile(resolve('scripts/narration.flac'), join(root, 'audio.flac'))
    const sound = await command('add', { name: 'VO', file: 'audio.flac', 'no-watch': true })
    assert.equal(sound.kind, 'audio')
    const select = { asset: video.id, clip: 'intro', track: 'v3', at: 30, frames: 30, from: 0 }
    assert.equal((await post('selection', JSON.stringify(select))).status, 200)
    const ctx = await command('selected', {})
    assert.equal(ctx.item.code, join(root, 'animation.js'))
    assert.equal(ctx.clip, 'intro')
    assert.equal(ctx.project, job.id)
    // A legacy inspector click alone is not an explicit live attachment.
    assert.deepEqual(await producer('hook', null, { out: root }), {})
    const state = await (await get('state')).json()
    assert.equal(state.assets.length, 3)
    assert.ok(!JSON.stringify(state).includes(root))
    const patch = {
      role: 'picture',
      layers: [
        { id: 'intro', asset: video.id, track: 'v3', at: 30, from: 0, frames: 30, fit: 'pip' },
        { id: 'plate', asset, track: 'v2', at: 5, from: 0, frames: 19 },
      ],
    }
    assert.equal(propose(job, patch, 1).revision, 1)
    const music = {
      role: 'music',
      layers: [{ id: 'bed', asset: sound.id, track: 'a2', at: 4, from: 0, frames: 41, gain: 0.2 }],
    }
    assert.equal(propose(job, music, 1).revision, 2)
    assert.throws(() => propose(job, patch, 1), /submitted/)
    const opts = proposedOptions(job)
    assert.equal(opts.layers.length, 3)
    const primary = [
      { id: 'first', from: 240, to: 338 },
      { id: 'second', from: 0, to: 99 },
      { id: 'third', from: 240, to: 297 },
    ]
    const result = await publish(job.p, { ...opts, primary })
    assert.equal(result.output.frames, 254)
    assert.equal(result.output.audio, 'aac')
    const xml = await readFile(join(result.dir, 'timeline.xml'), 'utf8')
    assert.equal(xml.match(/<track>/g).length, 5)
    assert.match(xml, /<clipitem id="v3-0">.*?<start>30<\/start><end>60<\/end>/s)
    assert.match(xml, /<clipitem id="a2-0">.*?<start>4<\/start><end>45<\/end>/s)
    assert.match(xml, /<stillframe>TRUE<\/stillframe>/)
    const mp4 = join(result.dir, 'cut.mp4')
    const before = await rgb(mp4, 0.04),
      inside = await rgb(mp4, 0.59),
      after = await rgb(mp4, 1.15)
    assert.ok(
      inside[0] > 180 && inside[1] < 75 && inside[2] < 95,
      'expected a red insert in the actual MP4: ' + inside
    )
    assert.ok(before[1] > 75 || before[0] < 180)
    assert.ok(after[1] > 75 || after[0] < 180)
    const op = await read(join(result.dir, 'actions.json'))
    assert.equal(assemble(op).layers.length, 3)
    assert.equal(assemble(op).frames, 254)
    await command('begin', { asset: video.id, name: 'Animation' })
    await command('finish', { asset: video.id, file: 'video.mp4', 'no-watch': true })
    assert.equal(job.library.get(video.id).revision, 2)
    assert.equal((await get('asset?asset=' + video.id + '&rev=1')).status, 200)
    const old = await stat(mp4)
    app.close()
    app = await studio({ root, initial, mediaRoot, resume: job.id, producer: true })
    await app.active.done
    assert.equal(app.active.status, 'ready', app.active.error)
    assert.equal(app.active.p.version, 2)
    assert.equal(app.active.library.get(video.id).revision, 2)
    assert.equal((await stat(mp4)).size, old.size)
    assert.deepEqual((await (await get('state')).json()).edit.primary, undefined)
    assert.equal((await post('selection', 'null')).status, 200)
    assert.deepEqual(await producer('hook', null, { out: root }), {})
  }
)
test('connected clips move with their own source, split cleanly and keep music fixed', async () => {
  const { retimeLayers, waveBars, itemAt } = await import('../public/multitrack.js')
  const a = { id: 'a', from: 100, to: 200 },
    b = { id: 'b', from: 200, to: 300 }
  const orig = { spans: primarySpans([a, b], 24) }
  const music = { ...camera, id: 'music', track: 'a2', at: 0, frames: 200 }
  const fx = { ...camera, id: 'cue', track: 'a3', at: 130, follow: true }
  assert.deepEqual(
    retimeLayers(orig, [b, a], [music, fx]).map((c) => c.at),
    [0, 30]
  )
  const split = cutAt(orig.spans[1], 115, 'new')
  assert.equal(retimeLayers(orig, [a, ...split], [fx])[0].at, 130)
  assert.deepEqual(retimeLayers(orig, [a], [music, fx]), [{ ...music, frames: 100 }])
  assert.equal(retimeLayers(orig, [a, { ...b, from: 235 }], [fx])[0].from, 5)
  const partial = retimeLayers(orig, [a, { ...b, from: 235 }], [fx])[0]
  assert.equal(partial.frames, 7)
  assert.deepEqual(retimeLayers(orig, [a, { ...b, from: 230, to: 330 }], [fx])[0].at, 130)
  assert.throws(() => retimeLayers(orig, [a], [{ ...fx, follow: false }]))
  const peaks = waveBars([0, 100, 0, 45, 80, 100], 6, { from: 1, frames: 4, gain: 0.5 }, 4)
  assert.deepEqual(peaks, [0.5, 0, 0.225, 0.4])
  const media = {
    id: uid,
    revision: 2,
    kind: 'video',
    duration: 0.2,
    history: [{ revision: 1, kind: 'video', duration: 4 }],
  }
  assert.equal(itemAt(media, 1).duration, 4)
  assert.equal(itemAt(media, 7), undefined)
  assert.equal(resolveLayers([{ ...camera, revision: 1 }], [media], 98, 24)[0].revision, 1)
  assert.throws(() => resolveLayers([{ ...camera, revision: 2 }], [media], 98, 24))
})
test(
  'packaged studio provides editable source, peaks and repeatable versions after abort',
  { timeout: 60000 },
  async (t) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'cocut-example-')))
    const initial = { ...(await sample()), extras: true }
    const app = await studio({ root, initial, mediaRoot: root, producer: true })
    t.after(async () => {
      app.close()
      await rm(root, { recursive: true, force: true, maxRetries: 3 })
    })
    const j = app.active
    await j.done
    assert.equal(j.status, 'ready', j.error)
    assert.deepEqual(
      j.p.edit.layers.map((c) => c.track),
      ['v2', 'a2', 'a3']
    )
    const data = j.library.snapshot()
    assert.equal(data.assets.length, 4)
    assert.ok(
      data.assets
        .filter((a) => a.kind === 'audio')
        .every((a) => a.wave.length === 720 && Math.max(...a.wave) > 2)
    )
    assert.equal(data.assets[0].codeName, 'dawn.mjs')
    assert.equal(
      (await read(join(j.dir, 'v1', 'actions.json'))).actions.filter((a) => a.op === 'place').length,
      3
    )
    const old = await readFile(join(j.dir, 'v1', 'cut.mp4'))
    app.execute(j, () => publish(j.p, j.p.options))
    j.controller.abort()
    await j.done
    assert.equal(j.p.version, 1)
    assert.ok(!(await readdir(j.dir)).some((f) => f === 'v2' || f.startsWith('.render-')))
    assert.equal(j.status, 'ready', j.error)
    app.execute(j, () => publish(j.p, j.p.options))
    await j.done
    assert.equal(j.status, 'ready', j.error)
    assert.equal(j.p.version, 2)
    assert.deepEqual(old, await readFile(join(j.dir, 'v1', 'cut.mp4')))
    const second = await studio({ root, resume: j.id, mediaRoot: root })
    try {
      await second.active.done
      assert.equal(second.active.status, 'ready', second.active.error)
      assert.equal(second.active.p.version, 2)
      assert.equal(second.active.library.snapshot().assets.length, 4)
      await publish(j.p, j.p.options)
      const v3 = await readFile(join(j.dir, 'v3', 'cut.mp4'))
      await assert.rejects(publish(second.active.p, second.active.p.options), /已有同名版本/)
      assert.deepEqual(await readFile(join(j.dir, 'v3', 'cut.mp4')), v3)
      assert.equal((await read(join(j.dir, 'project.json'))).version, 3)
      assert.ok(!(await readdir(j.dir)).some((f) => f.startsWith('.render-')))
    } finally {
      second.close()
    }
  }
)

test('agent pointer grips the edited edge and skips unchanged or unrelated clips', () => {
  const old = { id: 'bell', asset: uid, at: 12, frames: 80, track: 'a3' }
  const grip = (delta) => placementGrip(old, { ...old, ...delta })
  assert.equal(grip({ at: 15 }), 0.4)
  assert.equal(grip({ frames: 75 }), 1)
  assert.equal(grip({ at: 16, frames: 76 }), 0)
  assert.equal(grip({ gain: 0.3 }), null)
  assert.equal(grip({ asset: randomUUID(), at: 60 }), null)
  assert.equal(grip({ id: 'other', at: 60 }), null)
})

test('an audio transient follows a cut to the exact 48 kHz sample, including fractional frame rates', async (t) => {
  const { layerGraph } = await import('../lib/layers.js')
  const dir = await mkdtemp(join(tmpdir(), 'cocut transient-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const path = join(dir, 'pulse.wav')
  await encode(['-f', 'lavfi', '-i', 'aevalsrc=eq(n\\,1000)*0.7:s=48000:d=0.15', '-c:a', 'pcm_s16le', path])
  for (const [fps, at] of [
    [24, 286],
    [30000 / 1001, 77],
  ]) {
    const target = Math.round((at * 48000) / fps) + 1000
    const mix = layerGraph(
      'anullsrc=r=48000:cl=stereo,atrim=duration=20[a]',
      { frames: at + 8, layers: [{ id: 'hit', asset: 'cue', at, from: 0, frames: 3, track: 'a3' }] },
      { width: 128, height: 72, audio: true, fps },
      { get: () => ({ kind: 'audio', path }) },
      { first: 0 }
    )
    const chunks = []
    await encode(
      [
        ...mix.args,
        '-filter_complex',
        mix.graph,
        '-map',
        mix.audio,
        '-ac',
        '2',
        '-ar',
        '48000',
        '-f',
        's16le',
        'pipe:1',
      ],
      { data: (b) => chunks.push(b) }
    )
    const samples = Buffer.concat(chunks)
    assert.ok(samples.readInt16LE(target * 4) > 1000)
    assert.ok(samples.readInt16LE(target * 4 + 2) > 1000)
    assert.equal(samples.subarray(0, target * 4).some(Boolean), false)
  }
})
