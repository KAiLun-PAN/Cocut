import assert from 'node:assert/strict'
import test from 'node:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { peaks } from '../wave.js'
import { waveColumns } from '../web/core.js'
import { encode } from '../../lib/media.js'

test('音频静音段归零，保留反相立体声和单个采样点，按源入点、缩放及增益绘制', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cocut-audio-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const bytes = Buffer.alloc(48000 * 4)
  const out = join(dir, 'signal.wav')
  for (let i = 24000; i < 28800; i++) {
    const v = Math.round(Math.sin((i * 2 * Math.PI * 4000) / 48000) * 20000)
    bytes.writeInt16LE(v, i * 4)
    bytes.writeInt16LE(-v, i * 4 + 2)
  }
  bytes.writeInt16LE(9000, 4800 * 4 + 2)
  await writeFile(join(dir, 'raw.pcm'), bytes)
  await encode(['-f', 's16le', '-ar', 48000, '-ac', 2, '-i', join(dir, 'raw.pcm'), out])
  const asset = { wave: await peaks(out), frames: 50 }
  assert.equal(asset.wave.hz, 200)
  assert.equal(await peaks(out), asset.wave)
  for (const n of [10, 100, 800]) {
    const cols = waveColumns(asset, null, '50/1', n)
    assert.ok(cols[(2 * n) / 10] > 0.6)
    assert.equal(cols[2 * n * 0.4], 0)
    assert.equal(cols[n], 1)
    assert.ok(cols[n + 1] > 0.75)
    assert.ok(cols.slice(2 * n * 0.6).every((v) => v === 0))
  }
  const clip = { from: 20, frames: 10, gain: 0.25 }
  const trim = waveColumns(asset, clip, '50/1', 100)
  assert.equal(trim[98], 0)
  assert.equal(trim[100], 0.5)
  assert.ok(waveColumns(asset, { ...clip, gain: 0 }, '50/1', 100).every((v) => v === 0))
  const offset = waveColumns({ ...asset, audioOffset: 0.1 }, null, '50/1', 100)
  assert.equal(offset[100], 0)
  assert.equal(offset[120], 1)
})
test('长音频缩略图覆盖整个可见区间，两段相邻裁剪可以逐列拼回原波形', () => {
  const packed = Buffer.alloc(2000)
  for (let i = 0; i < 1000; i++) {
    packed[2 * i] = i % 240
    packed[2 * i + 1] = i % 126
  }
  const asset = { wave: { hz: 200, packed: packed.toString('base64') }, frames: 125 }
  const full = waveColumns(asset, null, '25/1', 500)
  const a = waveColumns(asset, { from: 0, frames: 50 }, '25/1', 200)
  const b = waveColumns(asset, { from: 50, frames: 75 }, '25/1', 300)
  assert.deepEqual([...full], [...a, ...b])
})
