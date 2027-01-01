import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { fps } from '../web/core.js'
import { sceneEngine } from '../web/scene-render.js'
import { sceneLang } from '../web/scene.js'
import { drawTitles, titleState } from '../../public/graphics.js'

// The plugin inlines the graphics renderer. Drive the same script with real
// canvas compositing and controllable media clocks instead of wall-clock sleeps.
const source = (await readFile(new URL('../web/player.js', import.meta.url), 'utf8'))
  .replace(/^import .*$/gm, '')
  .replace(/^export /gm, '')
const settle = () => new Promise((resolve) => setImmediate(resolve))
function project() {
  const main = (id, at, from, frames) => ({ id, at, from, frames, asset: 'source', track: 'v1' })
  return {
    id: 'p',
    version: 1,
    studio: true,
    frames: 100,
    rate: '25/1',
    width: 640,
    height: 360,
    render: 'stale.mp4',
    soundtrack: 'soundtrack.m4a',
    assets: [
      { id: 'source', kind: 'video', file: 'raw.mp4', audio: true },
      { id: 'overlay', kind: 'video', file: 'alpha.webm', audio: true },
      { id: 'still', kind: 'image', file: 'still.png' },
      { id: 'audio', kind: 'audio', file: 'effect.m4a' },
      { id: 'score', kind: 'audio', file: 'duplicate.wav' },
    ],
    tracks: ['v1', 'v2', 'v3', 'a2', 'a3', 'score', 'sub', 'title'].map((id) => ({ id })),
    clips: [
      main('first', 0, 50, 25),
      main('second', 25, 75, 25),
      main('third', 50, 150, 35),
      main('last', 85, 5, 15),
      { id: 'overlay', track: 'v2', asset: 'overlay', at: 10, frames: 22, from: 2, opacity: 0.65 },
      {
        id: 'still',
        track: 'v3',
        asset: 'still',
        at: 14,
        frames: 11,
        from: 0,
        fit: 'pip',
        scale: 0.2,
        x: 0,
        y: 0,
      },
      { id: 'audio', track: 'a2', asset: 'audio', at: 8, frames: 32, from: 0, gain: 0.4 },
      { id: 'bed', track: 'score', asset: 'score', at: 0, frames: 100, from: 0 },
      { id: 'caption-0', type: 'caption', track: 'sub', metadata: { index: 0 } },
      { id: 'caption-1', type: 'caption', track: 'sub', metadata: { index: 1 } },
      { id: 'title', type: 'title', track: 'title', metadata: { index: 0 } },
    ],
    edit: {
      captions: [
        { id: 1, text: 'First', start: 0, end: 1.4 },
        { id: 2, text: 'Second', start: 1.6, end: 2.6 },
      ],
      storyboard: { style: 'captions', scenes: [], shots: [{ at: 44, frames: 5, zoom: 1.2 }] },
    },
  }
}
function harness(resolver = (f) => f) {
  const children = [],
    calls = [],
    errors = [],
    paint = []
  const titles = createCanvas(640, 360)
  titles.style = {}
  const stage = {
    append: (n) => children.push(n),
    style: {
      setProperty(name, value) {
        this[name] = value
      },
      removeProperty(name) {
        delete this[name]
      },
    },
  }
  const document = {
    createElement(kind) {
      const n = createCanvas(640, 360)
      let clock = 0
      Object.assign(n, {
        kind,
        style: {},
        dataset: {},
        paused: true,
        seeking: false,
        readyState: 0,
        videoWidth: 640,
        videoHeight: 360,
        naturalWidth: 640,
        naturalHeight: 360,
        setAttribute() {},
        removeAttribute() {},
        load() {},
        remove() {
          children.splice(children.indexOf(n), 1)
        },
        async play() {
          n.paused = false
        },
        pause() {
          n.paused = true
        },
        seeks: 0,
      })
      if (kind === 'canvas') return n
      Object.defineProperty(n, 'currentTime', {
        get() {
          return clock
        },
        set(v) {
          clock = v
          n.seeks++
        },
      })
      Object.defineProperty(n, 'src', {
        set(f) {
          n.file = f
          const c = n.getContext('2d')
          c.fillStyle = f === 'raw.mp4' ? '#0000ff' : f === 'alpha.webm' ? '#ff0000' : '#00ff00'
          c.fillRect(0, 0, f === 'alpha.webm' ? 320 : 640, 360)
          n.readyState = 4
        },
      })
      return n
    },
  }
  class AudioContext {
    createGain() {
      return { connect() {}, disconnect() {}, gain: { value: 0 } }
    }
    createMediaElementSource(node) {
      return {
        connect(amp) {
          node.amp = amp
        },
        disconnect() {},
      }
    }
    async close() {}
  }
  const livePlayer = runInNewContext(source + '\nlivePlayer', {
    document,
    window: { AudioContext },
    fps,
    sceneLang,
    sceneEngine,
    titleState,
    performance,
    setTimeout,
    drawTitles(...args) {
      paint.push(args[5])
      drawTitles(...args)
    },
  })
  const player = livePlayer({
    titles,
    stage,
    media: (f) => {
      calls.push(f)
      return resolver(f)
    },
    toast: (e) => errors.push(e),
  })
  const node = (id) => children.find((n) => n.dataset.clip === id)
  return { player, children, calls, errors, paint, node, titles, stage }
}
test('动效叠字保留原画面，整段重绘只替换当前素材', () => {
  const compose = runInNewContext(source + '\nliveComposition', { sceneLang, sceneEngine, fps })
  const p = project()
  const bind = (overlay) => {
    p.edit.liteScene = `scene('题字',{clip:'overlay',overlay:${overlay}},[text('X',{edit:'标题'})])`
    return compose(p)
  }
  const over = bind(true)
  const full = bind(false)
  assert.equal(over.lanes.get('v2')[0].file, 'alpha.webm')
  assert.equal(full.lanes.get('v2').length, 0)
  assert.equal(full.lanes.get('v3')[0].file, 'still.png')
  assert.deepEqual(over.z, full.z)
})

test('主轨标注始终盖住后加载的解码画布，图层重排后仍在首个可见文字层下方', async () => {
  const { player, children } = harness()
  const p = project()
  p.clips = [p.clips[0]]
  p.edit.liteScene = "scene('标注',{clip:'first',overlay:true},[text('90°',{edit:'角度'})])"
  const [group] = sceneEngine.planes(sceneLang.read(p.edit.liteScene), p.clips, fps(p.rate))
  player.show(p, 12)
  await settle()
  for (const order of [undefined, ['sub', 'v2', 'title', 'v1'], ['v1', 'sub', 'title']]) {
    p.edit.trackOrder = order
    player.show(p, 12)
    const z = player.depth()
    const picture = children.find((n) => n.dataset.primaryFrame === '')
    assert.ok(z[group.track] > picture.style.zIndex)
    for (const text of [z.sub, z.title]) if (text > z.v1) assert.ok(z[group.track] < text)
  }
  p.edit.trackOrder = ['sub', 'title', 'v2', 'v1']
  player.show(p, 12)
  const z = player.depth()
  assert.ok(z.free > z.v2 + 1 && z.free < z.title)
})

test('同源连续镜头不跳播，后续断点预解码，切换版本继续复用原片', async () => {
  const { player, children, calls, node, errors } = harness()
  const p = project()
  player.show(p, 12, { force: true })
  await settle()
  const first = node('first'),
    warm = node('third')
  assert.equal(first.currentTime, 62 / 25 + 0.001)
  assert.equal(warm.currentTime, 150 / 25 + 0.001)
  assert.ok(warm.paused && warm.hidden && warm.muted)
  assert.equal(calls.filter((f) => f === 'raw.mp4').length, 1)
  assert.ok(!calls.includes('stale.mp4') && !calls.includes('duplicate.wav'))
  first.currentTime = 3
  const seeks = first.seeks
  player.show(p, 25, { play: true })
  assert.equal(node('second'), first)
  assert.equal(first.seeks, seeks)
  assert.ok(!first.paused && !first.hidden)
  player.show(p, 50, { play: true })
  assert.equal(node('third'), warm)
  assert.ok(!warm.paused && !warm.hidden)
  assert.ok(first.hidden && first.paused)
  warm.currentTime = 6.21
  assert.equal(player.currentFrame(), 55)
  player.pause()
  assert.ok(children.every((n) => n.paused))
  const revision = { ...p, draft: true, version: 2 }
  player.show(revision, 54)
  assert.equal(node('third'), warm)
  assert.equal(calls.filter((f) => f === 'raw.mp4').length, 1)
  assert.equal(player.currentFrame(), 54)
  assert.deepEqual(errors, [])
  player.reset()
  assert.equal(children.length, 0)
})
test('局部草稿严格遵循帧范围，画中画、音量提升和静音不污染源状态', async () => {
  const { player, node, children } = harness()
  const p = project(),
    before = structuredClone(p)
  const draft = {
    id: 'overlay',
    values: { opacity: 0.25, scale: 0.5, x: 0.8, y: 0.1 },
    range: { start: 12, end: 20 },
  }
  player.show(p, 11, { draft, play: true })
  await settle()
  const layer = node('overlay')
  assert.equal(layer.style.opacity, 0.65)
  assert.equal(node('audio').volume, 0.4)
  assert.ok(layer.muted && !node('soundtrack').paused && !node('audio').muted)
  player.show(p, 12, { draft, play: true })
  assert.equal(layer.style.opacity, 0.25)
  assert.equal(layer.style.left, '40%')
  assert.equal(layer.style.top, '5%')
  assert.equal(layer.style.width, '50%')
  assert.equal(layer.style.objectFit, 'contain')
  player.show(p, 20, { draft, play: true })
  assert.equal(layer.style.opacity, 0.65)
  assert.equal(layer.style.objectFit, 'cover')
  player.show(p, 20, { play: true, draft: { id: 'first', values: { gain: 1.75 } } })
  assert.equal(node('first').amp.gain.value, 1.75)
  player.show(p, 21, { play: true, muted: true })
  const playback = children.filter((n) => n.kind === 'video' || n.kind === 'audio')
  assert.ok(playback.length && playback.every((n) => n.muted))
  assert.ok(children.some((n) => n.kind === 'canvas' && n.dataset.primaryFrame === ''))
  assert.equal(node('first').amp.gain.value, 1)
  player.show(p, 44)
  assert.equal(node('second').style.width, '120%')
  assert.deepEqual(p, before)
})
test('全片字幕位置同步，文字只改选中一句，独立标题草稿可以撤回', async () => {
  const { player, paint } = harness()
  const p = project()
  const draft = { id: 'caption-0', values: { text: 'Edited', all: true, x: 0.3, y: 0.5 } }
  player.show(p, 12, { draft })
  assert.equal(paint.at(-1).cue.text, 'Edited')
  player.show(p, 42, { draft })
  assert.equal(paint.at(-1).cue.text, 'Second')
  assert.equal(paint.at(-1).cue.x, 0.3)
  assert.equal(paint.at(-1).cue.y, 0.5)
  player.show(p, 42)
  assert.equal(paint.at(-1).cue.x, undefined)
  const scene = { cue: 1, kind: 'label', title: 'Before', lines: [], start: 0, end: 1.2 }
  const next = { ...p, edit: { ...p.edit, storyboard: { style: 'studio', scenes: [scene] } } }
  player.show(next, 14, { draft: { id: 'title', values: { text: 'After' } } })
  assert.equal(paint.at(-1).scene.title, 'After')
  player.show(next, 14)
  assert.equal(paint.at(-1).scene.title, 'Before')
  assert.equal(p.edit.captions[0].text, 'First')
})
test('选帧截图按透明像素、位置、透明度和层级合成，读图中移动则取消', async () => {
  const { player, node } = harness()
  player.show(project(), 18)
  await settle()
  const jpeg = await player.snapshot()
  const out = createCanvas(640, 360).getContext('2d')
  out.drawImage(await loadImage(jpeg), 0, 0)
  const [r, g, b] = out.getImageData(200, 100, 1, 1).data
  assert.ok(Math.abs(r - 166) < 5 && g < 5 && Math.abs(b - 89) < 5)
  assert.ok(out.getImageData(500, 100, 1, 1).data[2] > 250)
  assert.ok(out.getImageData(20, 20, 1, 1).data[1] > 250)
  node('first').seeking = true
  const stale = player.snapshot()
  player.reset()
  assert.equal(await stale, undefined)
})
test('实时改轨序同步到取帧和字幕手柄，撤销重排恢复单画布，离开 Studio 清理样式', async () => {
  const p = project()
  p.edit.storyboard.scenes = [{ cue: 1, kind: 'question', title: 'Why?', lines: [], start: 0, end: 1.4 }]
  const { player, children, node, titles, stage } = harness()
  const sub = () => children.find((n) => n.dataset.liveTrack === 'sub')
  const picture = async () => {
    const ctx = createCanvas(640, 360).getContext('2d')
    ctx.drawImage(await loadImage(await player.snapshot()), 0, 0)
    return ctx
  }
  const visibleText = (ctx) =>
    ctx.getImageData(250, 288, 140, 35).data.some((v, i) => i % 4 === 0 && v > 200)
  player.show(p, 18)
  await settle()
  assert.ok(visibleText(await picture()))
  assert.equal(sub(), undefined)
  const first = node('first')
  p.edit.trackOrder = ['title', 'sub', 'v3', 'v2', 'v1']
  player.show(p, 18)
  assert.equal(visibleText(await picture()), false)
  assert.ok(sub().style.zIndex < stage.style['--caption-z'])
  assert.ok(stage.style['--caption-z'] < titles.style.zIndex)
  p.edit.trackOrder = ['sub', 'v2', 'title', 'v1', 'v3']
  player.show(p, 18)
  assert.ok(sub().style.zIndex > node('overlay').style.zIndex)
  assert.ok(node('overlay').style.zIndex > titles.style.zIndex)
  assert.ok(visibleText(await picture()))
  assert.ok((await picture()).getImageData(20, 20, 1, 1).data[0] > 150)
  p.edit.trackOrder.unshift(p.edit.trackOrder.splice(3, 1)[0])
  player.show(p, 18)
  assert.equal(first, node('first'))
  assert.ok(first.style.zIndex > stage.style['--caption-z'])
  assert.ok((await picture()).getImageData(20, 20, 1, 1).data[2] > 250)
  assert.equal(visibleText(await picture()), false)
  delete p.edit.trackOrder
  player.show(p, 18)
  assert.equal(sub(), undefined)
  assert.ok(visibleText(await picture()))
  p.edit.trackOrder = ['sub', 'v1']
  player.show(p, 18)
  assert.ok(sub())
  player.reset()
  assert.equal(children.length, 0)
  assert.equal(titles.style.zIndex, '')
  assert.equal(stage.style['--caption-z'], undefined)
})
test('分层绘制保留图文去重和关键词配色，文本更新后取消去重', () => {
  const { player, children } = harness()
  const p = project()
  p.edit.trackOrder = ['sub', 'title', 'v1']
  p.edit.storyboard.scenes = [
    { cue: 1, kind: 'label', title: 'First!', lines: [], start: 0, end: 1.4, highlight: 'TEST' },
  ]
  player.show(p, 15)
  const sub = children.find((n) => n.dataset.liveTrack === 'sub')
  assert.ok(sub.data().every((v) => v === 0))
  player.show(p, 15, { draft: { id: 'caption-0', values: { text: 'TEST it' } } })
  const pixels = sub.data()
  assert.ok(pixels.some((r, i) => i % 4 === 0 && r > 220 && pixels[i + 2] < 180))
  player.show(p, 15)
  assert.ok(sub.data().every((v) => v === 0))
})
test('异步加载时快速换片和暂停不会触发旧镜头播放，离开工程释放全部节点', async () => {
  let resolve
  const later = new Promise((done) => {
    resolve = done
  })
  const { player, children, node } = harness((f) => (f === 'raw.mp4' ? later : f))
  const p = project()
  player.show(p, 10, { play: true })
  await settle()
  player.show(p, 59, { play: true })
  player.pause()
  resolve('raw.mp4')
  await settle()
  assert.equal(node('third').currentTime, 159 / 25 + 0.001)
  assert.ok(children.every((n) => n.paused))
  player.reset()
  assert.equal(children.length, 0)
})
test('试听新配乐时停旧声道，关闭配乐时保留独立音效并接受静音空轨', async () => {
  const { player, node, children, calls } = harness()
  const p = project()
  p.soundtracks = { talk: 'talk.wav', off: 'sfx.wav' }
  const audition = async (music) => {
    player.show(p, 11, { play: true, draft: { id: 'bed', values: { music } } })
    await settle()
    return children.filter((n) => n.dataset.liveTrack === 'soundtrack' && !n.paused).map((n) => n.file)
  }
  assert.deepEqual(await audition('talk'), ['talk.wav'])
  assert.deepEqual(await audition('off'), ['sfx.wav'])
  p.soundtracks.off = null
  player.show(p, 10, { play: true })
  await settle()
  assert.ok(node('audio') && !calls.includes('duplicate.wav'))
  assert.deepEqual(await audition('off'), [])
})

test('口播配乐预设试听和保存值独立于人声与提示音', async () => {
  const { player, node } = harness()
  const p = project()
  p.edit.musicGain = 0.7
  player.show(p, 12, { play: true })
  await settle()
  assert.equal(node('soundtrack').volume, 0.7)
  player.show(p, 12, { play: true, draft: { id: 'bed', values: { gain: 0.35 } } })
  assert.equal(node('soundtrack').volume, 0.35)
  assert.equal(node('audio').volume, 0.4)
  assert.equal(node('first').volume, 1)
  player.show(p, 12, { play: true, draft: { id: 'bed', values: { gain: 0 } } })
  assert.equal(node('soundtrack').muted, true)
  assert.equal(node('audio').muted, false)
  player.show(p, 12, { play: true })
  assert.equal(node('soundtrack').volume, 0.7)
  assert.equal(p.edit.musicGain, 0.7)
})

test('监视器按显示文字命中字幕、图文主标题和各行副标题，不命中隐藏轨和普通画面', () => {
  const { player } = harness()
  const p = project()
  player.show(p, 23)
  assert.equal(player.pickText(0.5, 0.845)?.cue, 1)
  assert.equal(player.pickText(0.1, 0.3), undefined)
  const scene = {
    cue: 1,
    kind: 'checklist',
    title: 'Snowline',
    lines: ['North', 'South'],
    start: 0,
    end: 1.4,
  }
  const next = { ...p, edit: { ...p.edit, storyboard: { style: 'studio', scenes: [scene] } } }
  player.show(next, 23)
  assert.equal(player.pickText(0.25, 0.3)?.key, 'text')
  assert.equal(player.pickText(0.33, 0.44)?.key, 'line0')
  assert.equal(player.pickText(0.33, 0.59)?.key, 'line1')
  player.show(
    { ...next, tracks: p.tracks.map((t) => ({ ...t, hidden: ['sub', 'title'].includes(t.id) })) },
    23
  )
  assert.equal(player.pickText(0.5, 0.845), undefined)
  assert.equal(player.pickText(0.33, 0.44), undefined)
})
