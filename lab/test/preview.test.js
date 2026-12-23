import assert from 'node:assert/strict'
import test from 'node:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, rm, writeFile, stat } from 'node:fs/promises'
import { createCanvas } from '@napi-rs/canvas'
import { encode } from '../../lib/media.js'
import { preview, previewPath } from '../preview.js'

async function fixture(t, name, kind) {
  const dir = await mkdtemp(join(tmpdir(), 'cocut-source-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const src = join(dir, name)
  const files = new Map([[name, { src, kind }]])
  const ctx = (revision) => ({ files, p: { version: revision }, cache: join(dir, 'cache', 'v' + revision) })
  return { src, ctx }
}

test('MOV 透明层保留两端 alpha，浏览器和分块传输共享同一 WebM，换版复用', async (t) => {
  const name = 'layer.mov'
  const { src, ctx } = await fixture(t, name, 'video')
  const width = 128,
    height = 72
  const frame = Buffer.alloc(width * height * 4)
  frame.fill(Buffer.from([255, 0, 0, 255]), 0, frame.length / 2)
  const encodeMov = () =>
    encode(
      [
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgba',
        '-s',
        '128x72',
        '-framerate',
        25,
        '-i',
        'pipe:0',
        '-c:v',
        'qtrle',
        src,
      ],
      { input: [frame, frame, frame] }
    )
  await encodeMov()
  const [a, b] = await Promise.all([previewPath(name, ctx(1)), previewPath(name, ctx(2))])
  assert.deepEqual(a, b)
  assert.equal(a.mime, 'video/webm')
  const file = await stat(a.path)
  const data = await preview(name, 0, ctx(3))
  assert.equal(data.mime, a.mime)
  assert.equal(Buffer.from(data.data, 'base64').length, file.size)
  assert.equal((await stat(a.path)).ino, file.ino)
  const alpha = []
  await encode(
    ['-c:v', 'libvpx-vp9', '-i', a.path, '-vf', 'alphaextract', '-frames:v', 1, '-f', 'rawvideo', 'pipe:1'],
    { data: (b) => alpha.push(b) }
  )
  const mask = Buffer.concat(alpha)
  assert.ok(mask[128 * 10] > 240)
  assert.ok(mask[128 * 60] < 15)
  frame.fill(0)
  await encodeMov()
  assert.notEqual((await previewPath(name, ctx(4))).path, a.path)
})

test('可播 MP4 和原图不转码，不接收未登记文件和越界分块', async (t) => {
  const { src, ctx } = await fixture(t, 'primary.mp4', 'video')
  const rgb = Buffer.alloc(64 * 36 * 3, 102)
  await encode(
    [
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-s',
      '64x36',
      '-i',
      'pipe:0',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv444p',
      src,
    ],
    { input: [rgb, rgb] }
  )
  const bound = ctx(1)
  assert.deepEqual(await previewPath('primary.mp4', bound), { path: src, mime: 'video/mp4' })
  const png = src + '.png'
  await writeFile(png, createCanvas(20, 20).toBuffer('image/png'))
  bound.files.set('still.png', { src: png, kind: 'image' })
  assert.deepEqual(await previewPath('still.png', bound), { path: png, mime: 'image/png' })
  await assert.rejects(previewPath('missing.jpg', bound), /未知素材/)
  await assert.rejects(previewPath('../primary.mp4', bound), /未知素材/)
  await assert.rejects(preview('primary.mp4', 1, bound), /无效分块/)
})

test('按需生成的大 WAV 文件通过 Range 直读，桌面分块使用小型 AAC 代理', async (t) => {
  const { src, ctx } = await fixture(t, 'music.wav', 'audio')
  let created
  ctx(1).files.set('music.wav', {
    kind: 'audio',
    async ensure() {
      created ??= encode(['-f', 's16le', '-ar', 48000, '-ac', 2, '-i', 'pipe:0', src], {
        input: [Buffer.alloc(48000 * 4 * 3)],
      })
      await created
      return src
    },
  })
  assert.deepEqual(await previewPath('music.wav', ctx(1)), { path: src, mime: 'audio/wav' })
  const chunk = await preview('music.wav', 0, ctx(2))
  assert.equal(chunk.mime, 'audio/mp4')
  assert.equal(chunk.count, 1)
  assert.equal(Buffer.from(chunk.data, 'base64').toString('ascii', 4, 8), 'ftyp')
})
