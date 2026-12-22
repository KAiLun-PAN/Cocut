import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createCanvas, Path2D } from '@napi-rs/canvas'
import { sequence } from '../public/sequence.js'
import { stage } from '../public/stage.js'
import { markPath, paintMark } from '../public/mark.js'
import { choreography } from '../public/motion.js'
import { handles, reviewRows } from '../public/gestures.js'

const motion = JSON.parse(await readFile(new URL('../public/motion.json', import.meta.url)))
const screen = { width: 1536, height: 864 }
const rect = (x, y, width, height) => ({ x, y, width, height, bottom: y + height })
const layout = {
  ruler: rect(72, 552, 1440, 21),
  samples: rect(72, 580, 1440, 15),
  marks: rect(72, 601, 1440, 23),
  v2: rect(72, 629, 1440, 36),
  subs: rect(72, 670, 1440, 27),
  shots: rect(72, 702, 1440, 72),
  audio: rect(72, 779, 1440, 44),
  bank: [rect(18, 171, 144, 81)],
  crew: [],
  assets: { 'card-1': { rect: rect(171, 171, 144, 81), name: 'Title' } },
  inspector: rect(1220, 116, 281, 360),
  panel: rect(1200, 51, 336, 476),
  transport: rect(405, 489, 724, 34),
}
const analysis = {
  meta: { duration: 12, fps: 30, audio: true },
  audio: { wave: Array(60).fill(72) },
  thumbs: Array.from({ length: 12 }, (_, i) => ({ time: i + 0.5, contrast: 40, change: 20 })),
}
const edit = {
  frames: 300,
  rate: '30/1',
  proposals: [],
  spans: [
    { from: 0, to: 120, at: 0 },
    { from: 180, to: 360, at: 120 },
  ],
  layers: [{ asset: 'card', revision: 1, track: 'v2', at: 45, from: 0, frames: 84 }],
  captions: [
    { id: 1, start: 1, end: 2, text: 'One' },
    { id: 2, start: 6, end: 8, text: 'Two' },
  ],
}
const tape = sequence(edit, analysis)
function trace() {
  const jobs = handles(tape, analysis, layout)
  const sample = choreography(motion, layout, screen, jobs.values())
  return { jobs, sample }
}

test('the play mark faces right while flying pointers keep their northwest tip and curved recess', async () => {
  const icon = await readFile(new URL('../public/cocut.svg', import.meta.url), 'utf8')
  const studio = await readFile(new URL('../public/index.html', import.meta.url), 'utf8')
  const logo = await readFile(new URL('../public/wordmark.svg', import.meta.url), 'utf8')
  const dart = icon.match(/<path[^>]+ d="([^"]+)"/)[1]
  assert.ok(logo.includes('d="' + dart + '"'))
  assert.match(logo, />CoCut</)
  const brand = new Path2D(dart)
  const ctx = createCanvas(100, 100).getContext('2d')
  assert.ok(ctx.isPointInPath(brand, 89, 46))
  assert.ok(!ctx.isPointInPath(brand, 22, 46))
  assert.ok(ctx.isPointInPath(brand, 21, 14) && ctx.isPointInPath(brand, 19, 84))
  assert.match(studio, /<img src="wordmark.svg"/)
  assert.match(studio, /<use href="#cocutMark" stroke="white"/)
  const c = createCanvas(56, 56).getContext('2d')
  const path = new Path2D(markPath)
  const inside = (x, y) => c.isPointInPath(path, x, y)
  assert.ok(inside(0, 0) && inside(15.2, 6.8) && inside(5.3, 16.7))
  // The circular recess leaves more ink at the center than a V, but
  // still removes the straight chord between the two wing tips.
  assert.ok(inside(8.9, 10.35))
  assert.ok(!inside(10, 11.5) && !inside(13, 10) && !inside(8, 15))
  for (const scale of [0.72, 0.94, 1, 1.2]) {
    c.clearRect(0, 0, 56, 56)
    paintMark(c, path, 12, 10, scale, '#ff8844', true)
    const ink = (x, y) => c.getImageData(x, y, 1, 1).data[3]
    assert.ok(ink(12, 10) > 0)
    assert.ok(ink(12 + Math.floor(15 * scale), 10 + Math.floor(7 * scale)) > 0)
    assert.ok(ink(12 + Math.floor(5 * scale), 10 + Math.floor(16 * scale)) > 0)
    assert.equal(ink(9, 7), 0)
    assert.equal(ink(23, 30), 0)
  }
})

test('free movement retains holds, a short click, and historical trails only while moving', () => {
  const path = [
    [
      'timeline',
      1,
      [80, 100],
      [
        [2200, 860, 320, 24, 'm'],
        [4000, 860, 320, 0, 'h'],
        [5000, 860, 320, 0, 'c'],
        [10000, 860, 320, 0, 'h'],
      ],
    ],
  ]
  const at = choreography(path, layout, screen, [], 15.75)
  const move = at(0.11)[0]
  assert.equal(move.kind, 'm')
  assert.equal(move.trail.length, 2)
  for (const [i, t] of [2, 4].entries()) {
    const past = at(0.11 - t / 945)[0]
    assert.equal(move.trail[i].x, past.x)
    assert.equal(move.trail[i].y, past.y)
  }
  assert.equal(at(0.32)[0].x, at(0.47)[0].x)
  assert.equal(at(0.32)[0].kind, 'h')
  assert.equal(at(0.32)[0].trail.length, 0)
  assert.ok(at(0.41)[0].pressed)
  assert.ok(!at(0.43)[0].pressed)
  assert.equal(at(0.98)[0].alpha, 1)
})

test('an asset is carried from its pinned thumbnail to the actual lane and its hand waits after release', () => {
  const { jobs, sample } = trace()
  const layer = tape.layers[0],
    placement = jobs.get('叠加:' + layer.seq)
  assert.ok(placement.assigned)
  const item = layout.assets['card-1'].rect
  const grab = sample(placement.start).find((p) => p.job === placement)
  assert.equal(grab.x, item.x + item.width * 0.42)
  assert.equal(grab.y, item.y + item.height * 0.5)
  const hand = (t) => sample(t).find((p) => p.id === grab.id)
  const mid = hand((placement.start + placement.end) / 2)
  assert.equal(mid.pressed, true)
  assert.equal(mid.tone, grab.tone)
  const after = hand(placement.end + 0.0001)
  assert.equal(after.pressed, false)
  assert.equal(after.x, layout.shots.x + (1440 * 45) / 300 + 0.42 * ((1440 * 84) / 300 - 1))
  assert.equal(after.y, layout.v2.y + layout.v2.height / 2)
  const origin = jobs.get('字幕:' + tape.captions[0].seq).a
  const row = reviewRows(layout.panel)[0]
  assert.ok(origin[1] > row.y && origin[1] < row.y + row.height)
})

test('28 identities persist after the opening fade, with no jumps on action boundaries or seeking', () => {
  const { jobs, sample } = trace()
  assert.ok([...jobs.values()].every((g) => g.assigned))
  const ids = sample(0).map((p) => [p.id, p.tone])
  assert.equal(ids.length, 28)
  let prev = sample(0)
  for (let i = 1; i <= 945; i++) {
    const frame = sample(i / 945)
    assert.deepEqual(
      frame.map((p) => [p.id, p.tone]),
      ids
    )
    const busy = frame.filter((p) => p.job)
    assert.equal(new Set(busy.map((p) => p.job.id)).size, busy.length)
    for (const [j, p] of frame.entries()) {
      if (i >= 4) assert.equal(p.alpha, 1)
      assert.ok(Math.hypot(p.x - prev[j].x, p.y - prev[j].y) < screen.width * 0.13)
    }
    prev = frame
  }
  const before = sample(0.467)
  sample(0.93)
  assert.deepEqual(sample(0.467), before)
})

test('a rejected take stays visible, travels with the lift and clears its source before ripple', () => {
  const canvas = createCanvas(screen.width, screen.height)
  const ctx = canvas.getContext('2d'),
    mark = new Path2D(markPath)
  const draw = stage({ ctx, mark, analysis, tape, motion, images: [] })
  const { jobs, sample } = trace()
  const take = tape.parts.find((p) => p.remove),
    job = jobs.get('移除:' + take.id)
  const sampleRed = (x, y) => {
    const [r, , b, a] = ctx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data
    return a > 100 && r > b
  }
  const render = (t) => {
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    draw(t, layout, screen)
  }
  render(job.start - 0.02)
  assert.ok(sampleRed(job.a[0] - 60, job.a[1] + 7))
  const when = (job.start + job.end) / 2
  const held = sample(when).find((p) => p.job === job)
  render(when)
  assert.ok(sampleRed(held.x - 32, held.y + 9))
  render(job.end + 0.002)
  assert.equal(sampleRed(job.a[0] - 60, job.a[1] + 7), false)
})

test('narrow replays keep idle hands off hidden cards even when the bin is below the timeline', () => {
  const compact = {
    ...layout,
    bank: [rect(10, 265, 90, 50)],
    floatingMain: true,
    assets: { hidden: { rect: rect(120, 268, 88, 50), floating: true } },
    inspector: null,
    panel: null,
  }
  for (const [width, count] of [
    [585, 10],
    [820, 16],
    [1024, 22],
    [1280, 28],
  ]) {
    const sample = choreography(motion, compact, { ...screen, width }, [])
    const people = sample(0.72)
    assert.equal(people.length, count)
    for (const p of people) {
      assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y))
      assert.ok(p.x >= 0 && p.x < width && p.y < screen.height)
      if (['media', 'controls', 'inspector'].includes(motion[p.id][0])) {
        assert.ok(p.y >= compact.ruler.y && p.y <= compact.ruler.bottom)
      }
    }
  }
})

test('dense dialogue gives picture cuts and captions a continuous drag before optional passes', () => {
  const lines = 49
  const spans = Array.from({ length: 14 }, (_, i) => ({ from: 25 * i, to: 25 * i + 20, at: 20 * i }))
  const dense = sequence(
    {
      ...edit,
      spans,
      frames: 280,
      captions: Array.from({ length: lines }, (_, i) => ({
        id: i + 1,
        text: String(i),
        start: i * 0.18,
        end: i * 0.18 + 0.14,
      })),
    },
    analysis
  )
  const saved = structuredClone(dense)
  const jobs = handles(dense, analysis, layout)
  const sample = choreography(motion, layout, screen, jobs.values(), 18)
  const subtitles = [...jobs.values()].filter((x) => x.task === '字幕')
  assert.equal(subtitles.length, lines)
  const snaps = [...jobs.values()].filter((x) => x.task === '吸附')
  assert.ok(subtitles[0].start > snaps[0].end)
  for (const g of jobs.values()) {
    if (!['取景', '切分', '移除', '吸附', '字幕', '叠加'].includes(g.task)) continue
    assert.ok(g.assigned, g.id)
    const pick = sample(g.start).find((p) => p.job === g)
    const drop = sample(g.end - 0.000001).find((p) => p.job === g)
    assert.equal(pick.id, drop.id)
    assert.ok(pick.pressed && drop.pressed)
    assert.ok(Math.hypot(drop.x - g.b[0], drop.y - g.b[1]) < 0.05)
  }
  assert.deepEqual(dense, saved)
})
