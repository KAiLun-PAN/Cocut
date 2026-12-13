import assert from 'node:assert/strict'
import { test } from 'node:test'
import { basename, dirname, join } from 'node:path'
import { stat, readFile } from 'node:fs/promises'
import { setTimeout as pause } from 'node:timers/promises'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { sample } from '../lib/options.js'
import { maxPictures, referenceImages } from '../lib/reference-images.js'

// Use a mock file-list writer even on a desktop. Tests must never access
// the developer's clipboard. The extraction and rendering here are real.
async function fixture(t, options = {}) {
  const source = await sample()
  const abort = new AbortController()
  t.after(() => abort.abort())
  const batches = []
  const job = {
    source,
    status: 'ready',
    p: { analysis: { meta: { fps: 24, rate: '24/1', duration: 24 } } },
  }
  const refs = [
    { track: 'v1', asset: 'main', clip: 's0', from: 0, at: 0, frames: 78 },
    { track: 'v1', asset: 'main', clip: 's1', from: 180, at: 78, frames: 61 },
    { capture: 'crop', area: 'cut', at: 30 },
  ]
  const pixels = createCanvas(39, 36).toBuffer('image/jpeg', 84)
  const selection = { refs, images: [{ capture: 'crop', data: pixels.toString('base64') }] }
  const copy = referenceImages({
    signal: abort.signal,
    getWriter: async () => async (files) => batches.push(files),
    ...options,
  })
  const run = (owner = selection, current = () => owner) => copy(job, owner, current)
  return { job, run, abort, batches, refs, pixels, selection }
}
async function gone(path) {
  for (let i = 0; i < 120; i++) {
    const failure = await stat(path).then(
      () => null,
      (e) => e.code
    )
    if (failure === 'ENOENT') return
    await pause(15)
  }
  assert.fail('Temporary previews were not removed')
}
test('two occurrences and a crop are three ordered, private, independent JPEGs', async (t) => {
  const { job, run, abort, batches, refs, pixels } = await fixture(t)
  assert.deepEqual(await run(), { count: 3 })
  const files = batches[0]
  assert.deepEqual(
    files.map((p) => basename(p)),
    ['01-V1-0-78f.jpg', '02-V1-78-139f.jpg', '03-crop-cut-30f.jpg']
  )
  assert.equal(new Set(files.map(dirname)).size, 1)
  for (const file of files) {
    assert.notEqual(file, job.source.path)
    assert.ok(!file.includes(basename(job.source.path)))
    if (process.platform !== 'win32') {
      assert.equal((await stat(dirname(file))).mode & 0o077, 0)
      assert.equal((await stat(file)).mode & 0o077, 0)
    }
  }
  const [a, b, c] = await Promise.all(files.map((f) => readFile(f)))
  assert.notDeepEqual(a, b)
  assert.deepEqual(c, pixels)
  for (const buf of [a, b]) {
    const image = await loadImage(buf)
    assert.equal(image.width, 896)
    assert.ok(image.height > 88 && image.height <= 984)
    assert.ok(!buf.includes(job.source.path))
  }
  await assert.rejects(run({ refs: [refs[2]] }), /第 1 项/)
  assert.ok((await stat(files[0])).isFile())
  assert.equal(batches.length, 1)
  assert.deepEqual(await run({ refs: [refs[0]] }), { count: 1 })
  await gone(dirname(files[0]))
  abort.abort()
  await gone(dirname(batches[1][0]))
  await assert.rejects(run(), /选区已更新/)
})

test('a paste never points to missing, stale, excessive or partially rendered items', async (t) => {
  const { job, run, batches, selection, refs } = await fixture(t)
  await assert.rejects(run({ refs: [] }), /请选/)
  await assert.rejects(run({ refs: Array(maxPictures + 1).fill(refs[0]) }), /请选/)
  await assert.rejects(
    run(selection, () => ({ ...selection })),
    /选区已更新/
  )
  job.status = 'working'
  await assert.rejects(run(), /选区已更新/)
  job.status = 'review'
  let owner = selection
  let n = 0
  await assert.rejects(
    run(owner, () => (++n <= 2 ? owner : null)),
    /选区已更新/
  )
  job.library = {
    get() {
      throw Error('secret-path.mp4')
    },
  }
  await assert.rejects(
    run({ refs: [refs[0], { ...refs[1], asset: 'removed' }] }),
    (e) => /第 2 项/.test(e.message) && !e.message.includes('secret-path')
  )
  assert.deepEqual(batches, [])
})

test('a newer selection cancels the pending copy and overlapping requests do not interleave', async (t) => {
  let release
  const writer = new Promise((r) => {
    release = r
  })
  const { run, selection } = await fixture(t, { getWriter: () => writer })
  let active = selection,
    written = false
  const pending = run(selection, () => active)
  await assert.rejects(run(), /正在准备/)
  active = null
  release(async () => {
    written = true
  })
  await assert.rejects(pending, /选区已更新/)
  assert.equal(written, false)
})

test('caption cards expire and a writer failure does not pass through a local path', async (t) => {
  const { run, batches, job } = await fixture(t, { ttl: 70 })
  job.p.edit = { captions: [{ id: 8, start: 1, text: 'Morning' }] }
  const ref = { cue: 8, at: 24, frames: 48, track: 'sub', asset: 'main' }
  await run({ refs: [ref, { ...ref, unsaved: true }] })
  const [first, second] = batches[0]
  assert.notDeepEqual(await readFile(first), await readFile(second))
  await gone(dirname(first))
  let failed
  const broken = await fixture(t, {
    getWriter: async () => async (files) => {
      failed = files[0]
      throw Error(join('/private', 'unavailable'))
    },
  })
  await assert.rejects(
    broken.run({ refs: [ref] }),
    (e) => /当前系统/.test(e.message) && !e.message.includes('private')
  )
  await gone(dirname(failed))
})
