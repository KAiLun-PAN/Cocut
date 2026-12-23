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

test('未导出的修改按最新入点、字幕和图文取帧，不读取上一版成片', async (t) => {
  const ctx = await fixture(t, '25/1', 8, 480, 270)
  const { p, files } = ctx
  const source = files.get(p.render)
  files.set('original.mp4', source)
  // Keep a stale entry deliberately. It is not the render for this revision.
  p.render = undefined
  p.version++
  p.assets = [{ id: 'main', file: 'original.mp4', kind: 'video' }]
  p.clips = [{ track: 'v1', asset: 'main', at: 0, from: 1, frames: 7 }]
  p.frames = 7
  p.edit = { rate: p.rate, captions: [], storyboard: { style: 'captions', scenes: [] } }
  const pixels = async () => {
    const { src } = await still(ctx, 3)
    const canvas = createCanvas(p.width, p.height).getContext('2d')
    canvas.drawImage(await loadImage(src), 0, 0)
    return canvas.getImageData(0, 0, p.width, p.height).data
  }
  const base = await pixels()
  assert.ok(base[1] > 240 && base[0] < 15)
  p.edit.captions.push({ id: 1, text: 'LATEST', start: 0, end: 1 })
  const titled = await pixels()
  const changed = (a, b, top, bottom) => {
    let count = 0
    for (let i = top * p.width * 4; i < bottom * p.width * 4; i += 4)
      if (Math.abs(a[i + 1] - b[i + 1]) > 60) count++
    return count
  }
  assert.ok(changed(titled, base, 210, 260) > 100)
  ctx.edit = { ...p.edit, captions: [{ ...p.edit.captions[0], y: 0.5 }] }
  const moved = await pixels()
  assert.equal(changed(moved, base, 210, 260), 0)
  assert.ok(changed(moved, base, 110, 160) > 100)
  ctx.edit.storyboard.scenes.push({ kind: 'label', title: 'TITLE', lines: [], start: 0, end: 1 })
  const scene = await pixels()
  assert.ok(changed(scene, moved, 0, p.height) > 100)
})
