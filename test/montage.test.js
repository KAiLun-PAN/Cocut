import { filters } from '../lib/render.js'
import { layerGraph } from '../lib/layers.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, copyFile, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { studio } from '../lib/studio.js'
import { lengths, takeWindow, montageSource } from '../lib/montage.js'
import { encode, inspect, inputFlags } from '../lib/media.js'
import { publish } from '../lib/project.js'
import { sequence, assemble } from '../public/sequence.js'
import { plan } from '../lib/edit.js'

test('tempo quantization conserves frames and never extends short inputs', () => {
  for (let count = 2; count <= 24; count++) {
    const capacities = Array.from({ length: count }, (_, i) =>
      i % 4 ? 0.6 + ((i * 135) % 79) * 0.12 : 0.6
    )
    for (const target of [count, 1.63 * count, 3.92 * count, 240]) {
      const rows = lengths(capacities, target, 84)
      const max = capacities.map((x) => Math.floor(x * 30 + 0.0001))
      assert.equal(
        rows.reduce((a, b) => a + b),
        Math.min(
          Math.round(target * 30),
          max.reduce((a, b) => a + b)
        )
      )
      rows.forEach((n, i) => assert.ok(Number.isInteger(n) && n <= max[i] && n >= 15))
    }
  }
  const ideal = lengths([42, 23, 12], 16, 84)
  assert.deepEqual(ideal, [171, 108, 201])
  assert.throws(() => lengths([2, 2, 2], 1, 84))
  assert.throws(() => lengths([0.42, 2], 2, 84))
  assert.throws(() => montageSource(['one.mp4']))
  assert.throws(() => montageSource(['one.mp4', 'two.mp4'], { aspect: 'arbitrary' }))
})
test('a steady stretch beats a cut, foreground obstruction or abrupt audio drop', () => {
  const thumbs = Array.from({ length: 10 }, (_, time) => ({
    time,
    light: 125,
    contrast: 46,
    change: 4,
    edgeJump: 4,
  }))
  const audio = thumbs.map((x) => ({ time: x.time, db: -24 }))
  const start = takeWindow(thumbs, 10, 90)
  assert.ok(start > 0)
  for (const bad of [{ change: 106 }, { edgeJump: 134 }, { light: 1 }]) {
    const rows = structuredClone(thumbs)
    Object.assign(rows[5], bad)
    const selected = takeWindow(rows, 10, 90)
    assert.ok(selected > 150 || selected + 90 <= 150 || (bad.change && selected === 150))
  }
  audio[5].db = -85
  const selected = takeWindow(thumbs, 10, 90, audio)
  assert.ok(selected > 150 || selected + 90 <= 150)
})
test(
  'a multi-source project with sound and silent clips can reorder, export, and reopen without originals',
  { timeout: 90000 },
  async (t) => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'cocut reel-')))
    const root = join(dir, 'projects')
    const travel = join(dir, "a ' b.mp4"),
      cutaway = join(dir, '第二段.mp4')
    await copyFile(resolve('examples/dawn.mp4'), cutaway)
    await copyFile(resolve('examples/first-light.mp4'), travel)
    const initial = montageSource([cutaway, travel], { target: 3, music: 'scenic', aspect: 'square' })
    let app = await studio({ root, mediaRoot: dir, initial })
    t.after(async () => {
      app.close()
      await rm(dir, { recursive: true, force: true, maxRetries: 5 })
    })
    const job = app.active
    await job.done
    assert.equal(job.status, 'ready', job.error)
    const { analysis, options, edit, output } = job.p
    assert.equal(output.width, 1080)
    assert.equal(output.height, 1080)
    assert.equal(output.frames, 90)
    assert.equal(output.audio, 'aac')
    assert.equal(analysis.reel.shots.length, 2)
    assert.equal(job.library.items.size, 2)
    assert.equal(edit.spans[0].id, 'take-1')
    assert.ok(edit.ambience[1] > 0)
    const ledger = sequence(edit, analysis)
    assert.equal(assemble(ledger).frames, 90)
    assert.ok(ledger.actions.some((a) => a.op === 'fade' && a.prelap === edit.ambience[1]))
    const a = analysis.reel.shots[0]
    assert.throws(
      () => plan(analysis, { ...options, primary: [{ id: 'cross', from: 0, to: a.count + 1 }] }),
      /边界/
    )
    const stale = { clips: analysis.reel.shots.map((s) => ({ asset: s.asset, revision: 99 })) }
    const request = await fetch(new URL('montage?id=' + job.id, app.url), {
      method: 'POST',
      headers: { 'X-Cocut': '1' },
      body: JSON.stringify(stale),
    })
    assert.equal(request.status, 400)
    await publish(job.p, { ...options, primary: [...options.primary].reverse() })
    assert.equal(job.p.output.frames, 90)
    app.close()
    await Promise.all([rm(travel), rm(cutaway)])
    app = await studio({ root, mediaRoot: dir, resume: job.id })
    await app.active.done
    assert.equal(app.active.status, 'ready', app.active.error)
    assert.equal(app.active.p.edit.spans[0].id, 'take-2')
    assert.equal(app.active.library.items.size, 2)
    assert.ok(
      !JSON.stringify((await (await fetch(new URL('state', app.url))).json()).analysis).includes(dir)
    )
  }
)
test('a short effect does not raise the rest of a continuous audio bed', { timeout: 45000 }, async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'cocut bed test-')))
  const path = join(dir, 'program.mp4')
  await encode([
    '-f',
    'lavfi',
    '-i',
    'color=c=0x091222:s=320x180:r=30:d=3',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=420:duration=3:sample_rate=48000',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    path,
  ])
  await encode([
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=840:duration=1:sample_rate=48000',
    join(dir, 'event.wav'),
  ])
  const app = await studio({
    root: join(dir, 'projects'),
    mediaRoot: dir,
    initial: { path, options: { mode: 'manual' } },
  })
  t.after(async () => {
    app.close()
    await rm(dir, { recursive: true, force: true, maxRetries: 5 })
  })
  const job = app.active
  await job.done
  assert.equal(job.status, 'ready', job.error)
  const sound = await job.library.command({ action: 'add', file: 'event.wav', watch: false })
  const out = await publish(job.p, {
    mode: 'manual',
    layers: [{ id: 'accent', asset: sound.id, track: 'a3', gain: 0.05, at: 1, from: 0, frames: 28 }],
  })
  const mix = join(out.dir, 'cut.mp4')
  const meta = await inspect(mix)
  assert.ok(Math.abs(meta.audioDuration - 3) < 0.03)
  const chunks = []
  await encode([...inputFlags, '-i', mix, '-vn', '-ac', '1', '-ar', '48000', '-f', 's16le', 'pipe:1'], {
    data: (c) => chunks.push(c),
  })
  const bytes = Buffer.concat(chunks)
  const rms = (s) => {
    let sum = 0
    for (let i = s * 48000; i < s * 48000 + 12000; i++) sum += bytes.readInt16LE(i * 2) ** 2
    return Math.sqrt(sum / 12000)
  }
  assert.ok(Math.abs(20 * Math.log10(rms(2) / rms(0.5))) < 0.65)
  const doc = JSON.parse(await readFile(join(out.dir, 'verification.json'), 'utf8'))
  assert.equal(doc.checked, 1)
})

test(
  'late V2 insert covers exactly its scheduled frames at whole and fractional rates',
  { timeout: 45000 },
  async (t) => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'cocut picture-')))
    t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))
    const path = join(dir, 'title.mp4')
    await encode([
      '-f',
      'lavfi',
      '-i',
      'color=white:s=96x64:r=30:d=5',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      path,
    ])
    for (const [rate, fps] of [
      ['30/1', 30],
      ['30000/1001', 30000 / 1001],
    ]) {
      const mix = layerGraph(
        '[0:v]fps=' + rate + '[v]',
        {
          frames: 1200,
          rate,
          layers: [{ id: 'title', track: 'v2', asset: 'clip', at: 995, from: 0, frames: 135 }],
        },
        { width: 96, height: 64, fps },
        { get: () => ({ kind: 'video', path }) }
      )
      const buffers = []
      await encode(
        [
          '-f',
          'lavfi',
          '-i',
          'color=black:r=' + rate + ':s=96x64:d=41',
          ...mix.args,
          '-filter_complex',
          mix.graph + ';' + mix.video + 'scale=2:2,format=gray[out]',
          '-map',
          '[out]',
          '-frames:v',
          '1200',
          '-f',
          'rawvideo',
          '-threads',
          '1',
          'pipe:1',
        ],
        { data: (b) => buffers.push(b) }
      )
      const pixels = Buffer.concat(buffers)
      assert.equal(pixels.length, 4 * 1200)
      const lit = []
      for (let n = 0; n < 1200; n++) if (pixels[4 * n] > 200) lit.push(n)
      assert.deepEqual(
        lit,
        Array.from({ length: 135 }, (_, i) => 995 + i),
        rate
      )
    }
  }
)

test(
  'reordered ambience crosses before the picture cut and holds its level to the sample',
  { timeout: 15000 },
  async () => {
    const meta = { duration: 4, fps: 30, audio: 'aac', channels: 2 }
    const spans = [
      { from: 60, to: 90, at: 0 },
      { from: 15, to: 45, at: 30 },
      { from: 90, to: 120, at: 60 },
    ]
    const edit = { spans, frames: 90, rate: '30/1', ambience: [0, 12, 6] }
    const graph = filters(edit, meta)
    const buffers = []
    await encode(
      [
        '-f',
        'lavfi',
        '-i',
        "color=s=64x64:d=4:r=30[out0];aevalsrc='if(lt(t,2),0.2*sin(2*PI*720*t),0.2*sin(2*PI*360*t))':s=48000:d=4,pan=stereo|c0=c0|c1=c0[out1]",
        '-filter_complex',
        graph + ';[v]nullsink',
        '-map',
        '[a]',
        '-ac',
        '2',
        '-ar',
        '48000',
        '-f',
        'f32le',
        'pipe:1',
      ],
      { data: (c) => buffers.push(c) }
    )
    const pcm = Buffer.concat(buffers)
    assert.equal(pcm.length, 3 * 48000 * 2 * 4)
    function level(t, freq) {
      let sum = 0
      for (let i = -600; i < 600; i++) {
        const n = Math.round(t * 48000) + i
        sum += pcm.readFloatLE(n * 8) * Math.sin((2 * Math.PI * freq * n) / 48000)
      }
      return sum / 600
    }
    assert.ok(level(0.45, 360) > 0.19 && Math.abs(level(0.45, 720)) < 0.001)
    for (const t of [0.8, 1.9]) {
      for (const f of [360, 720])
        assert.ok(Math.abs(level(t, f) - Math.SQRT1_2 * 0.2) < 0.008, t + ' ' + f + ' Hz')
    }
    assert.ok(level(1.5, 720) > 0.19 && Math.abs(level(1.5, 360)) < 0.001)
    assert.ok(level(2.3, 360) > 0.19 && Math.abs(level(2.3, 720)) < 0.001)
  }
)
