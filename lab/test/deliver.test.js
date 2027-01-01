import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encode } from '../../lib/media.js'
import { deliver, summary } from '../deliver.js'
import { exportSchema } from '../export.js'
import { deliveryPlan } from '../web/core.js'

const film = { seconds: 112.44, width: 1920, height: 1080, fps: 25, audio: true }

test('不限体积时默认原画，限了体积就在限度内选最大的清晰画幅', () => {
  assert.equal(deliveryPlan(film).copy, true)
  assert.equal(deliveryPlan(film, { quality: 'small' }).copy, false)
  assert.equal(deliveryPlan(film, { maxHeight: 720 }).height, 720)
  // The master already fits: nothing sharper can be made from it.
  assert.equal(deliveryPlan({ ...film, bytes: 60e6 }, { maxSizeMB: 100 }).copy, true)
  assert.equal(deliveryPlan({ ...film, bytes: 160e6 }, { maxSizeMB: 100 }).copy, false)
  const sizes = [100, 25, 10, 3].map((maxSizeMB) => deliveryPlan(film, { maxSizeMB }))
  assert.deepEqual(
    sizes.map((p) => p.height),
    [1080, 720, 540, 360]
  )
  for (const [i, p] of sizes.entries()) {
    assert.ok(p.estimateMB <= [100, 25, 10, 3][i], 'stays inside the limit')
    assert.ok(p.estimateMB >= [100, 25, 10, 3][i] * 0.9, 'and spends it')
  }
  // Too small for a clean picture at any frame size: still made, but said.
  assert.deepEqual(
    sizes.map((p) => p.fits),
    [true, true, true, false]
  )
  // A more efficient codec keeps a larger frame for the same size.
  assert.ok(
    deliveryPlan(film, { format: 'hevc', maxSizeMB: 15 }).height >
      deliveryPlan(film, { maxSizeMB: 15 }).height
  )
  // No bits are spent past what the picture can use.
  const short = deliveryPlan({ ...film, seconds: 5 }, { maxSizeMB: 500 })
  assert.ok(short.estimateMB < 20 && short.height === 1080)
})

test('其他格式各有规则：ProRes 先保画幅，GIF 逐级缩小，音频按码率，非法参数被拒绝', () => {
  const mov = deliveryPlan(film, { format: 'mov', maxSizeMB: 1200 })
  assert.equal(mov.height, 1080)
  assert.equal(mov.name, '422 LT')
  assert.equal(deliveryPlan(film, { format: 'mov', maxSizeMB: 20 }).fits, false)
  assert.equal(deliveryPlan(film, { format: 'gif', maxSizeMB: 8 }).tries.length, 4)
  assert.equal(deliveryPlan(film, { format: 'gif' }).tries.length, 1)
  assert.equal(deliveryPlan(film, { format: 'mp3', maxSizeMB: 2 }).audioKbps, 128)
  assert.throws(() => deliveryPlan({ ...film, audio: false }, { format: 'mp3' }), /没有声音/)
  assert.throws(() => deliveryPlan(film, { format: 'avi' }), /不支持/)
  assert.throws(() => deliveryPlan(film, { maxSizeMB: 0.2 }), /1 MB/)
  const base = { project: '2d03fe0d-dfd6-4065-ba27-e7af1fd4dab1', version: 2 }
  assert.ok(exportSchema.parse({ ...base, format: 'hevc', maxSizeMB: 25 }))
  assert.throws(() => exportSchema.parse({ ...base, format: 'exe' }))
  assert.throws(() => exportSchema.parse({ ...base, output: '/tmp/x.mp4' }))
})

test('真实转码：体积上限被守住，原片不动，换格式后能读出对应的画幅', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cocut-deliver-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const master = join(dir, 'master.mp4')
  await encode([
    ...['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24:duration=3'],
    ...['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3'],
    ...['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '12', '-pix_fmt', 'yuv420p'],
    ...['-c:a', 'aac', '-shortest', master],
  ])
  const before = await stat(master)
  const same = await deliver(master, dir, {})
  assert.equal(same.file, master)
  assert.equal(summary(same).original, true)
  let seen = 0
  const small = await deliver(
    master,
    dir,
    { maxSizeMB: 1 },
    { progress: (p) => (seen = Math.max(seen, p)) }
  )
  assert.notEqual(small.file, master)
  assert.ok(small.bytes <= 1024 * 1024)
  assert.ok(seen > 0.9)
  const told = summary(small, { maxSizeMB: 1 })
  assert.equal(told.withinLimit, true)
  assert.equal(told.original, false)
  const gif = await deliver(master, dir, { format: 'gif', quality: 'small' })
  assert.equal(summary(gif).height, 270)
  assert.ok(gif.bytes > 1000 && gif.file.endsWith('.gif'))
  const sound = await deliver(master, dir, { format: 'mp3' })
  assert.ok(sound.bytes > 1000 && summary(sound).ext === 'mp3')
  assert.equal((await stat(master)).mtimeMs, before.mtimeMs)
})

test('画面简单的片子在同样的体积上限下保住原画幅，复杂的才缩小', () => {
  const media = { seconds: 6, width: 1280, height: 720, fps: 30, audio: true }
  // Without a master to judge by, 1 MB for six seconds of 720p is stepped down.
  assert.equal(deliveryPlan(media, { maxSizeMB: 1 }).height, 540)
  // A master of 1.3 MB says the picture is easy: 720p fits cleanly.
  const easy = deliveryPlan({ ...media, bytes: 1.3 * 1024 * 1024 }, { maxSizeMB: 1 })
  assert.deepEqual([easy.height, easy.fits, easy.copy], [720, true, false])
  // A master of 20 MB is busy footage. The usual floor still applies.
  assert.equal(deliveryPlan({ ...media, bytes: 20 * 1024 * 1024 }, { maxSizeMB: 1 }).height, 540)
})
