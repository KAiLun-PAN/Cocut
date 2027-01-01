import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { editSchema } from '../../lib/options.js'
import { plan as makePlan } from '../../lib/edit.js'
import { finish } from '../../lib/finish.js'
import { layerGraph } from '../../lib/layers.js'
import { encode, inspect } from '../../lib/media.js'
import { render } from '../../lib/render.js'
import { defaultTrackOrder } from '../../lib/track-order.js'
import { cleanFrame } from '../clean-frame.js'
import { sceneLang } from '../web/scene.js'
import { sceneEngine } from '../web/scene-render.js'

const boundScene = `
scene('card', {clip: 'card'}, [
  rect({x: 0.5, y: 0.5, w: 1, h: 1, color: '#0000ff'}),
  vector({size: 320, paths: [{fill: '#ff0000', d: 'M0 0H100V100H0Z'}]}),
])
`
const liteScene =
  boundScene +
  `scene('free', {at: [0.4, 0.5]}, [rect({w: 1, h: 1, color: '#00ff00'})])
`
const main = { id: 'take', track: 'v1', at: 0, from: 0, frames: 10, asset: 'main' }
const card = { id: 'card', track: 'v2', at: 2, from: 0, frames: 5, asset: 'stale', opacity: 0.5 }
const clips = [main, card]
const meta = { width: 320, height: 180, fps: 10 }
const plan = {
  frames: 10,
  duration: 1,
  sourceDuration: 1,
  rate: '10/1',
  proposals: [],
  spans: [{ id: 'take', at: 0, from: 0, to: 10, start: 0, end: 1, duration: 1, output: 0 }],
  layers: [card],
  captions: [],
  liteScene,
}

test('grouping shares the edited timeline, drops removed bindings and keeps source anchors', () => {
  const model = sceneLang.read(liteScene + "scene('anchor', {clip:'take'}, [circle({})])")
  const [bound, free] = sceneEngine.planes(model, clips, 10)
  assert.equal(bound.track, 'v2')
  assert.equal(bound.active(0.2).name, 'card')
  assert.equal(bound.active(0.7), undefined)
  assert.equal(bound.opacity(bound.active(0.3)), 0.5)
  assert.deepEqual(
    free.scenes.map((s) => s.name),
    ['free', 'anchor']
  )
  assert.deepEqual(
    sceneEngine.planes(model, [main], 10).map((p) => p.track),
    ['free']
  )
  const [moved] = sceneEngine.planes(model, [main, { ...card, at: 4, track: 'v3' }], 10)
  assert.equal(moved.track, 'v3')
  assert.deepEqual(moved.range(moved.scenes[0]), [0.4, 0.9])
})

test('clip controls update artwork without editing unrelated scenes, and picking follows the new transform', () => {
  const code = `
scene('card', { clip: 'card' }, [
  rect({ id: 'art', w: 0.5, h: 0.1, color: '#ff0000' }),
  text('Title', { id: 'title', edit: '标题', y: 0.9 }),
])
scene('other', { clip: 'other' }, [rect({ id: 'outside' })])
control('Angle', { type: 'slider', value: 0, bind: 'art.rotate' })
control('Shared', { value: 1, drive: ['art.opacity', 'outside.opacity'] })
`
  const fields = sceneLang.clipFields(sceneLang.read(code), card.id)
  assert.deepEqual(
    fields.controls.map((c) => c.label),
    ['Angle']
  )
  assert.deepEqual(
    fields.texts.map((el) => el.text),
    ['Title']
  )
  const updated = sceneLang.read(sceneLang.setProp(code, fields.controls[0].obj, 'value', 90))
  const [plane] = sceneEngine.planes(updated, clips, meta.fps)
  const c = createCanvas(320, 180).getContext('2d')
  const [art] = sceneEngine.paint(c, plane, { time: 0.3, W: 320, H: 180, range: plane.range })
  assert.ok(art.hit(160, 135))
  assert.ok(!art.hit(205, 90))
  assert.equal(c.getImageData(160, 135, 1, 1).data[0], 255)
  assert.equal(c.getImageData(205, 90, 1, 1).data[3], 0)
})

test('a missing or invisible binding never replaces unrelated footage', () => {
  const order = defaultTrackOrder.map((t) => (t === 'v2' ? 'v1' : t === 'v1' ? 'v2' : t))
  const base = layerGraph('[0:v]null[v]', { ...plan, layers: [], liteScene: '' }, meta)
  for (const edit of [
    { ...plan, trackOrder: order, liteScene: boundScene },
    { ...plan, layers: [], liteScene: "scene('a',{clip:'gone'},[circle({})])" },
  ]) {
    assert.deepEqual(layerGraph('[0:v]null[v]', edit, meta), base)
  }
})

test('overlay artwork keeps the underlying animated plate below the editable layer in export', () => {
  const media = { get: () => ({ path: '/plate.mov', kind: 'video' }) }
  const over = boundScene.replace("clip: 'card'", "clip: 'card', overlay:true")
  const renderGraph = (liteScene) => layerGraph('[0:v]null[v]', { ...plan, liteScene }, meta, media)
  const mix = renderGraph(over)
  assert.ok(mix.args.includes('/plate.mov'))
  assert.match(mix.graph, /\[v\]\[placed1\]overlay=.*\[vis1\];\s*\[vis1\]\[\w+\]overlay=/)
  assert.ok(!renderGraph(boundScene).args.includes('/plate.mov'))
})

test('artwork motion and text width constraints also apply to picking', () => {
  const code = `scene('move',{clip:'card',slideX:-0.4,slideIn:0.1},[
    circle({id:'dot',x:0.6,y:0.5,r:24,floatY:0.1,floatSpeed:0,floatPhase:1.5708}),
    text('A very long line of editable text',{x:0.1,y:0.4,maxWidth:0.2})
  ])`
  const [plane] = sceneEngine.planes(sceneLang.read(code), clips, meta.fps)
  const c = createCanvas(320, 180).getContext('2d')
  const [dot, label] = sceneEngine.paint(c, plane, { time: 0.2, W: 320, H: 180, range: plane.range })
  assert.ok(dot.hit(64, 108))
  assert.ok(!dot.hit(192, 90))
  assert.equal(label.box.w, 64)
})

test('an adjacent scene and subtitle share a plane, with correct group opacity and cue timing', () => {
  const edit = {
    ...plan,
    liteScene: boundScene,
    captions: [{ id: 1, start: 0, end: 1, text: 'OK' }],
    storyboard: { scenes: [], style: 'captions' },
    trackOrder: defaultTrackOrder.map((t) => (t === 'v2' ? 'v3' : t === 'v3' ? 'v2' : t)),
  }
  const mix = layerGraph('[0:v]null[v]', edit, meta)
  assert.equal(mix.args[mix.args.indexOf('-video_size') + 1], '320x180')
  const frames = [...mix.input]
  const center = (90 * 320 + 160) * 4
  assert.equal(frames[1][center + 3], 0)
  assert.ok(frames[3][center] > 120 && frames[3][center] < 135)
  assert.ok(frames[3][center + 3] > 120 && frames[3][center + 3] < 135)
  assert.equal(frames[3][center + 2], 0)
  assert.equal(frames[7][center + 3], 0)
  assert.ok(frames[3].subarray(320 * 140 * 4).some((v, i) => i % 4 === 3 && v > 200))
})

test('decoded MP4 and selected still match scene pixels, half-open ranges and transparency', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cocut-scene-export-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'base.mp4')
  await encode(['-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=10:d=1', '-c:v', 'libx264', path])
  const analysis = { meta: await inspect(path), thumbs: [] }
  const library = {
    get() {
      return { path, name: 'old', ...analysis.meta }
    },
  }
  const result = await render(
    path,
    analysis,
    plan,
    dir,
    () => {},
    new AbortController().signal,
    {},
    library
  )
  assert.equal(result.frames, 10)
  const chunks = []
  await encode(['-i', join(dir, 'cut.mp4'), '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], {
    data: (b) => chunks.push(b),
  })
  const bytes = Buffer.concat(chunks)
  const center = (n) => ((n * 180 + 90) * 320 + 160) * 3
  const rgb = (n) => [...bytes.subarray(center(n), center(n) + 3)]
  const near = (a, b) => a.length === 3 && a.every((v, i) => Math.abs(v - b[i]) < 12)
  for (const i of [0, 1, 7, 9]) assert.ok(near(rgb(i), [0, 0, 0]), String(rgb(i)))
  for (const i of [2, 3, 5, 6]) assert.ok(near(rgb(i), [128, 0, 0]), String(rgb(i)))
  assert.ok(near(rgb(4), [0, 255, 0]), String(rgb(4)))
  const p = {
    ...meta,
    rate: plan.rate,
    frames: 10,
    assets: [{ id: 'main', file: 'main' }],
    clips,
    edit: plan,
  }
  const files = new Map([['main', { src: path }]])
  const c = createCanvas(320, 180).getContext('2d')
  for (const i of [2, 4, 7]) {
    const still = await cleanFrame({ p, files }, i, { captions: true })
    c.drawImage(await loadImage(still.src), 0, 0)
    const pixel = [...c.getImageData(160, 90, 1, 1).data].slice(0, 3)
    assert.ok(near(pixel, rgb(i)), String(pixel))
  }

  // Two scenes bound to different lanes. Reordering the lanes changes the
  // frontmost object; the unrelated free overlay remains above both.
  const top = { ...card, track: 'v3', id: 'top', opacity: 1 }
  const stacked = {
    ...plan,
    layers: [card, top],
    liteScene: liteScene + "scene('top', {clip:'top'}, [rect({w:1,h:1,color:'#0000ff'})])",
  }
  const sample = async (frame, order) => {
    const edit = { ...stacked, trackOrder: order }
    const ctx = { files, p: { ...p, clips: [...clips, top], edit } }
    const still = await cleanFrame(ctx, frame, { captions: true })
    c.drawImage(await loadImage(still.src), 0, 0)
    return [...c.getImageData(160, 90, 1, 1).data].slice(0, 3)
  }
  const swapped = defaultTrackOrder.map((t) => (t === 'v2' ? 'v3' : t === 'v3' ? 'v2' : t))
  assert.ok(near(await sample(3), [0, 0, 255]))
  assert.ok(near(await sample(3, swapped), [128, 0, 127]))
  assert.ok(near(await sample(4, swapped), [0, 255, 0]))
})

test('the score fader scales only a music-only track without changing the preset or cue levels', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cocut-mix-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const analysis = {
    meta: { ...meta, duration: 1, rate: '10/1' },
    audio: { quiet: [], wave: [] },
    cues: [],
    retakes: [],
    thumbs: [],
  }
  const options = { mode: 'manual', music: 'talk', sfx: false }
  const edit = (musicGain) => makePlan(analysis, editSchema.parse({ ...options, musicGain }))
  const graph = async (plan) => {
    const mix = { args: [], graph: '[0:v]null[v]', audio: '[a]' }
    await finish(mix, plan, meta, dir, 1)
    return mix.graph
  }
  assert.throws(() => edit(-0.2))
  assert.throws(() => edit(2.1))
  assert.equal(edit(0.5).musicGain, 0.5)
  assert.deepEqual(edit(0).storyboard, edit().storyboard)
  assert.match(await graph(edit(0)), /volume=0\[bed\]/)
  assert.match(await graph(edit(0.5)), /volume=0\.52\[bed\]/)
  assert.match(await graph(edit(2)), /volume=2\.08\[bed\]/)
  const combined = edit(0)
  combined.storyboard.sounds = [{ time: 0.4, type: 'tap' }]
  assert.match(await graph(combined), /volume=1\.04\[bed\]/)
})

test('panel follows the authored text order and only previews targets in the same scene', () => {
  const model = sceneLang.read(`
    scene('片头', {clip:'card',styleTitle:'题字'}, [
      rect({id:'mark'}),text('题',{id:'title',edit:'标题',preview:'mark'}),
      text('注',{id:'note',edit:'脚注'}), text('期',{id:'date',edit:'日期',preview:'otherMark'}),
      text('底',{id:'credit',edit:'署名',preview:'credit'}),text('静态字')
    ])
    scene('片尾', {clip:'end'}, [circle({id:'otherMark'})])
    control('标题颜色',{type:'color',group:'色彩',value:'#008888',bind:'title.color'})
    control('署名字号',{type:'slider',value:36,group:'字号',bind:'credit.size'})
  `)
  const panel = sceneLang.clipFields(model, 'card')
  assert.equal(panel.authored, true)
  assert.deepEqual(
    panel.texts.map((item) => item.props.edit),
    ['标题', '脚注', '日期', '署名']
  )
  assert.deepEqual(panel.previews, ['mark', null, null, 'credit'])
  assert.deepEqual(
    panel.controls.map((item) => item.props.group),
    ['色彩', '字号']
  )
})

test('auto inspector exposes ordinary text and shapes only when no controls were authored', () => {
  const model = sceneLang.read(`
    scene('海报', {clip: 'card'}, [
      rect({id:'paper',pickable:false}),
      text('标题', {id:'heading'}),
      text('页码', {id:'num',edit:false}),
      circle({id:'dot'}),
      circle({id:'hidden',hidden:true})
    ])
    scene('other', {clip:'other'}, [text('旁白')])
  `)
  const fallback = sceneLang.clipFields(model, 'card')
  assert.equal(fallback.authored, false)
  assert.deepEqual(
    fallback.texts.map((el) => el.id),
    ['heading']
  )
  assert.deepEqual(
    fallback.elements.map((el) => el.id),
    ['dot']
  )
  assert.equal(sceneLang.clipFields(model, 'absent'), undefined)
})

test('subpixel control steps survive writes and entrances that finished before frame zero stay out of the panel', () => {
  const code = `scene('intro',{clip:'s0'},[text('A',{id:'a',edit:'标题',delay:-0.4,dur:0.36})])
    control('入场',{type:'choice',value:'rise',options:{rise:'上移',fade:'淡入'},bind:'a.enter'})
    control('字号',{value:42,min:42,max:200,step:0.01,bind:'a.size'})`
  const model = sceneLang.read(code)
  const group = sceneLang.clipFields(model, 's0')
  assert.deepEqual(
    group.inactive.map((c) => c.label),
    ['入场']
  )
  assert.deepEqual(
    group.controls.map((c) => c.label),
    ['字号']
  )
  for (const v of [42.01, 132.01, 0.00001]) {
    assert.equal(
      sceneLang.read(sceneLang.setProp(code, group.controls[0].obj, 'value', v)).elements[0].now.size,
      v
    )
  }
  for (const valid of [code.replace('-0.4', '-0.2'), code.replace("fade:'淡入'", "stagger:'逐字'")])
    assert.equal(sceneLang.clipFields(sceneLang.read(valid), 's0').controls.length, 2)
})
