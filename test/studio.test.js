import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { studio } from '../lib/studio.js'
import { sample } from '../lib/options.js'
import { analyze } from '../lib/project.js'
import { assemble } from '../public/sequence.js'
import { plan } from '../lib/edit.js'
test(
  'browser and CLI share a real edit, byte ranges, integrity audit and recoverable exports',
  { timeout: 60000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'cocut studio-')),
      initial = await sample()
    const app = await studio({ root, initial })
    t.after(async () => {
      app.close()
      await rm(root, { recursive: true, force: true })
    })
    const get = (s = '', args) => fetch(new URL(s, app.url), args)
    const post = (s, v) => get(s, { method: 'POST', headers: { 'X-Cocut': '1' }, body: JSON.stringify(v) })
    const job = app.active
    await job.done
    assert.equal(job.status, 'ready', job.error)
    assert.equal((await fetch(new URL('/state', app.url))).status, 403)
    assert.equal((await get('state', { headers: { Origin: 'https://example.com' } })).status, 403)
    assert.equal((await get('render', { method: 'POST' })).status, 404)
    assert.equal((await get('analysis.json')).status, 404)
    assert.equal((await get('cut.mp4?v=100')).status, 400)
    const range = await get('cut.mp4', { headers: { Range: 'bytes=1-100' } })
    assert.equal(range.status, 206)
    assert.equal((await range.arrayBuffer()).byteLength, 100)
    assert.equal((await get('cut.mp4', { headers: { Range: 'bytes=999999999-' } })).status, 416)
    const state = await (await get('state')).json()
    assert.equal(state.edit.frames, 378)
    assert.equal(state.edit.duration, 15.75)
    const read = async (path) => (await get(path)).json()
    const verify = await read('verification.json')
    assert.equal(verify.checked, 5)
    const actions = await read('actions.json')
    assert.equal(assemble(actions).frames, state.edit.frames)
    const sample2 = await analyze({ ...initial, serial: true, dir: root, emit: () => {} })
    assert.deepEqual(plan(sample2, initial.options), state.edit)
    const orig = await readFile(join(job.dir, 'v1', 'cut.mp4'))
    const edits = { ...initial.options, dedupe: false }
    const preview = await post('preview', { options: edits, version: 1 })
    assert.equal((await preview.json()).captions.length, 6)
    assert.equal((await post('render', { options: edits, version: 1 })).status, 200)
    await job.done
    assert.equal(job.status, 'ready', job.error)
    assert.equal(job.p.version, 2)
    assert.equal((await post('render', { options: edits, version: 1 })).status, 409)
    assert.equal((await read('state')).version, 2)
    assert.deepEqual(await readFile(join(job.dir, 'v1', 'cut.mp4')), orig)
    const restore = await post('restore', { version: 2, history: 1 })
    assert.deepEqual(await restore.json(), initial.options)
  }
)
