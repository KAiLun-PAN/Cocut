import assert from 'node:assert/strict'
import test from 'node:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, rm } from 'node:fs/promises'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { encode } from '../../lib/media.js'
import { still } from '../still.js'

async function fixture(t, rate, frames, width = 64, height = 36) {
  const dir = await mkdtemp(join(tmpdir(), 'cocut-still-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const src = join(dir, 'cut.mp4')
  const colors = ['ff0000', '00ff00', '0000ff'].map((hex) =>
    Buffer.alloc(width * height * 3, Buffer.from(hex, 'hex'))
  )
  await encode(
    [
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-s',
      width + 'x' + height,
      '-framerate',
      rate,
      '-i',
      'pipe:0',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      src,
    ],
    { input: Array.from({ length: frames }, (_, i) => colors[i % 3]) }
  )
  const p = { version: 1, render: 'cut-v1.mp4', rate, frames, width, height }
  return { p, files: new Map([[p.render, { src }]]) }
}

test('成片按 30000/1001 帧率取样，首帧、末帧与相邻帧无偏移', async (t) => {
  const ctx = await fixture(t, '30000/1001', 1002)
  const canvas = createCanvas(64, 36).getContext('2d')
  for (const frame of [0, 1, 2, 3, 29, 30, 1000, 1001]) {
    const { src } = await still(ctx, frame)
    assert.match(src, /^data:image\/jpeg;base64,/)
    const image = await loadImage(src)
    assert.deepEqual([image.width, image.height], [64, 36])
    canvas.drawImage(image, 0, 0)
    const rgb = canvas.getImageData(20, 20, 1, 1).data.slice(0, 3)
    assert.equal(rgb.indexOf(Math.max(...rgb)), frame % 3, 'frame ' + frame)
  }
})

test('竖屏成片按比例缩小，共享重复请求，工程换版后重新取帧', async (t) => {
  const ctx = await fixture(t, '25/1', 2, 720, 1280)
  const [a, b] = await Promise.all([still(ctx, 1), still(ctx, 1)])
  assert.equal(a, b)
  assert.equal(a, await still(ctx, 1))
  const image = await loadImage(a.src)
  assert.deepEqual([image.width, image.height], [540, 960])
  ctx.p.version++
  assert.notEqual(a, await still(ctx, 1))
})

test('成片拒绝越界帧、非整数及缺失的成片素材', async () => {
  const ctx = { p: { frames: 4, rate: '25/1', render: 'cut.mp4' }, files: new Map() }
  for (const frame of [-1, 4, 1.2, '1', NaN, Infinity])
    await assert.rejects(still(ctx, frame), /超出时间线/)
  await assert.rejects(still(ctx, 0), /成片不可用/)
})
