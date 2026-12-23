import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { encode } from '../../lib/media.js'
import { render } from '../../lib/render.js'
import { defaultTrackOrder } from '../../lib/track-order.js'
import { cleanFrame } from '../clean-frame.js'
import { still } from '../still.js'

const width = 384,
  height = 216,
  frames = 12,
  rate = '25/1',
  duration = frames / 25

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'cocut-compositor-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const source = join(dir, 'primary.mp4')
  await encode([
    '-f',
    'lavfi',
    '-i',
    'color=c=blue:size=384x216:rate=25:duration=' + duration,
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    source,
  ])
  const meta = { width, height, rate, frames, fps: 25, duration, audio: false }
  const files = new Map([['primary.mp4', { src: source }]])
  const assets = [{ id: 'main', file: 'primary.mp4', kind: 'video' }]
  const clips = [{ id: 'shot', track: 'v1', at: 0, from: 0, frames, asset: 'main' }]
  const layers = []
  for (const [track, color] of [
    ['v2', '#ff0000'],
    ['v3', '#00ff00'],
  ]) {
    const canvas = createCanvas(width, height),
      ctx = canvas.getContext('2d')
    ctx.fillStyle = color
    ctx.fillRect(0, 0, width, height)
    const file = track + '.png',
      src = join(dir, file)
    await writeFile(src, canvas.toBuffer('image/png'))
    files.set(file, { src })
    assets.push({ id: track, file, kind: 'image', revision: 1, path: src, name: track, width, height })
    const layer = { id: 'layer-' + track, asset: track, revision: 1, track, at: 0, from: 0, frames }
    layers.push(layer)
    clips.push(layer)
  }
  const library = { get: (id) => assets.find((a) => a.id === id) }
  const edit = {
    rate,
    frames,
    duration,
    sourceDuration: duration,
    proposals: [],
    spans: [{ from: 0, to: frames, at: 0, start: 0, end: duration, output: 0, duration }],
    layers,
    captions: [{ id: 1, start: 0, end: duration, text: 'CAPTIONS' }],
    storyboard: {
      style: 'studio',
      music: 'talk',
      sounds: [],
      shots: [],
      scenes: [{ start: 0, end: duration, title: 'TITLE', lines: [], kind: 'question' }],
    },
  }
  let version = 0
  return async (order) => {
    const plan = {
      ...edit,
      trackOrder: order && [...order, ...defaultTrackOrder.filter((id) => !order.includes(id))],
    }
    const p = { width, height, rate, frames, clips, assets, version: ++version, edit: plan }
    const ctx = { p, files }
    const folder = join(dir, String(version))
    await mkdir(folder)
    await render(
      source,
      { meta, thumbs: [], audio: { wave: [] } },
      plan,
      folder,
      () => {},
      undefined,
      {},
      library
    )
    const movie = 'cut-v' + version + '.mp4'
    files.set(movie, { src: join(folder, 'cut.mp4') })
    const draft = await still(ctx, 6)
    const exported = await still({ ...ctx, p: { ...p, render: movie } }, 6)
    const audio = []
    await encode(['-i', files.get(movie).src, '-map', '0:a:0', '-f', 's16le', 'pipe:1'], {
      data: (chunk) => audio.push(chunk),
    })
    return { draft, exported, clean: await cleanFrame(ctx, 6), audio: Buffer.concat(audio) }
  }
}

async function inspect({ src }) {
  const image = await loadImage(src)
  const c = createCanvas(width, height).getContext('2d')
  c.drawImage(image, 0, 0)
  const [r, g, b] = c.getImageData(12, 12, 1, 1).data
  const color = r > 180 ? 'red' : g > 180 ? 'green' : b > 180 ? 'blue' : 'title'
  const bottom = c.getImageData(100, 169, 184, 30).data
  let light = 0
  for (let i = 0; i < bottom.length; i += 4) if (bottom[i] + bottom[i + 1] + bottom[i + 2] > 490) light++
  return { color, caption: light > 25 }
}

test('未导出取帧和最终 MP4 按相同图层顺序叠放，主轨遮挡下方画面，字幕和图文可分层', async (t) => {
  const composite = await setup(t)
  const configurations = [
    [undefined, 'title', true],
    [['a2', 'score', 'sub', 'title', 'v3', 'v2', 'v1'], 'title', true],
    [['title', 'sub', 'v3', 'v2', 'v1'], 'title', false],
    [['sub', 'v2', 'title', 'v3', 'v1'], 'red', true],
    [['v2', 'v3', 'title', 'sub', 'v1'], 'red', false],
    [['v3', 'v2', 'sub', 'title', 'v1'], 'green', false],
    [['sub', 'v1', 'title', 'v3', 'v2'], 'blue', true],
    [['v1', 'v3', 'v2', 'title', 'sub'], 'blue', false],
  ]
  let baseline
  for (const [order, color, caption] of configurations) {
    const { draft, exported, clean, audio } = await composite(order)
    const label = order?.join(' > ') || 'legacy'
    baseline ??= audio
    assert.ok(audio.length && audio.equals(baseline), '导出音频不变 ' + label)
    assert.deepEqual(await inspect(draft), { color, caption }, '取帧 ' + label)
    assert.deepEqual(await inspect(exported), { color, caption }, '导出 ' + label)
    assert.deepEqual(await inspect(clean), { color, caption: false }, '无字幕底图 ' + label)
  }
})
