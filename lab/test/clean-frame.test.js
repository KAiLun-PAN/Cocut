import assert from 'node:assert/strict'
import test from 'node:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, rm } from 'node:fs/promises'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { encode } from '../../lib/media.js'
import { cleanFrame } from '../clean-frame.js'

test('字幕定位底图按入点读取主视频和叠加层，保留画中画且不烧录原字幕', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cocut-frame-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const src = join(dir, 'colors.mp4')
  const colors = ['ff0000', '00ff00', '0000ff', 'ffff00', '00ffff']
  await encode(
    [
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-s',
      '160x90',
      '-framerate',
      25,
      '-i',
      'pipe:0',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      src,
    ],
    {
      input: colors.map((hex) => Buffer.alloc(160 * 90 * 3, Buffer.from(hex, 'hex'))),
    }
  )
  const p = {
    width: 160,
    height: 90,
    rate: '25/1',
    frames: 3,
    assets: [{ id: 'video', file: 'colors', kind: 'video', revision: 1 }],
    clips: [
      { track: 'v1', asset: 'video', at: 0, from: 2, frames: 3 },
      {
        track: 'v2',
        asset: 'video',
        at: 1,
        from: 0,
        frames: 2,
        revision: 1,
        fit: 'pip',
        scale: 0.5,
        x: 0,
        y: 0,
      },
      { track: 'v3', asset: 'video', at: 1, from: 2, frames: 1, fit: 'pip', scale: 0.25, x: 0, y: 0 },
      { track: 'sub', at: 0, frames: 3, text: '不显示' },
    ],
  }
  const ctx = { p, files: new Map([['colors', { src }]]) }
  const pixels = async (i) => {
    const { src } = await cleanFrame(ctx, i)
    assert.match(src, /^data:image\/jpeg;base64,/)
    const image = await loadImage(src)
    assert.deepEqual([image.width, image.height], [160, 90])
    const canvas = createCanvas(160, 90).getContext('2d')
    canvas.drawImage(image, 0, 0)
    return (x, y) =>
      [...canvas.getImageData(x, y, 1, 1).data]
        .slice(0, 3)
        .map((c) => Number(c > 128))
        .join('')
  }
  const start = await pixels(0)
  assert.equal(start(10, 10), '001')
  const middle = await pixels(1)
  assert.equal(middle(10, 10), '001')
  assert.equal(middle(60, 25), '100')
  assert.equal(middle(120, 60), '110')
  const end = await pixels(2)
  assert.equal(end(10, 10), '010')
  assert.equal(end(120, 60), '011')
  const withCaption = await cleanFrame(ctx, 1)
  p.clips = p.clips.filter((c) => c.track !== 'sub')
  const withoutCaption = await cleanFrame(ctx, 1)
  assert.equal(withCaption.src, withoutCaption.src)
  p.assets[0].revision++
  await assert.rejects(cleanFrame(ctx, 1), /素材不可用/)
})

test('预览拒绝非整数、越界帧及不含主视频的空白帧', async () => {
  const ctx = { p: { rate: '25/1', frames: 3, clips: [] } }
  for (const i of [-1, 0.5, 3, '0', NaN]) await assert.rejects(cleanFrame(ctx, i), /超出时间线/)
  await assert.rejects(cleanFrame(ctx, 0), /没有主视频/)
})
