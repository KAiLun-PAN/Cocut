import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { encode } from '../../lib/media.js'
import { studio, studioFocus, studioSelection, studioScope } from '../studio.js'
import { selection, normalizedRegion, bindFrameRegion, frameRegion, cropFrame } from '../web/core.js'
import { references } from '../web/references.js'
import * as region from '../web/region.js'

test('0.8 面板的固定脚本列表直接提供框选和截图，已打开的 0.9 入口仍可用', async () => {
  const web = (name) => readFile(join(import.meta.dirname, '../web', name), 'utf8')
  const app = await web('app.js')
  assert.doesNotMatch(app, /from ['"]\.\/region\.js['"]/)
  const { runInNewContext } = await import('node:vm')
  const bundle = (js) => js.replace(/^import .*$/gm, '').replace(/^export /gm, '')
  const core = bundle(await web('core.js'))
  const entry = bundle(await web('region.js'))
  const check = '\n;({ bindFrameRegion, frameRegion, cropFrame })'
  const legacy = runInNewContext(core + check)
  const current = runInNewContext(core + '\n' + entry + check)
  for (const [key, fn] of Object.entries({ bindFrameRegion, frameRegion, cropFrame })) {
    assert.equal(typeof legacy[key], 'function')
    assert.equal(typeof current[key], 'function')
    assert.equal(region[key], fn)
  }
})

test('预览框选支持任意方向，排除画面外留白，忽略过小或越界区域', () => {
  const box = { left: 130, top: 40, width: 400, height: 200 }
  const from = { clientX: 330, clientY: 90 }
  const to = { clientX: 580, clientY: 390 }
  const region = { x: 0.5, y: 0.25, width: 0.5, height: 0.75 }
  assert.deepEqual(frameRegion(box, from, to), region)
  assert.deepEqual(frameRegion(box, to, from), region)
  assert.equal(frameRegion(box, from, { ...to, clientX: 332 }), undefined)
  assert.throws(() => selection({}, {}, undefined, region), /单帧/)
  for (const bad of [null, { x: NaN }, { y: -1 }, { height: 0 }, { width: '0.3' }, { x: 0.8 }])
    assert.throws(() => normalizedRegion(bad && { ...region, ...bad }), /画面/)
})

test('直接拖框只提交一次，点击整帧，取消与拖字幕不会误发引用', () => {
  const sent = []
  const stage = {
    ownerDocument: { createElement: () => ({ style: {} }) },
    append(el) {
      this.box = el
    },
    classList: { add() {}, remove() {} },
    hasPointerCapture: () => false,
    getBoundingClientRect: () => ({ left: 20, top: 50, width: 200, height: 100 }),
  }
  const control = bindFrameRegion(stage, {
    begin: () => ({ at: 0 }),
    submit: ({ at }, region) => sent.push({ at, region }),
    pick: () => assert.fail('拖动后重复提交'),
  })
  const a = {
    target: stage,
    button: 0,
    pointerId: 1,
    isPrimary: true,
    clientX: 20,
    clientY: 50,
    preventDefault() {},
  }
  const b = { ...a, clientX: 120, clientY: 100 }
  stage.onpointerdown(a)
  stage.onpointermove(b)
  assert.equal(stage.box.style.width, '50%')
  stage.onpointerup(b)
  stage.onclick(b)
  const region = { x: 0, y: 0, width: 0.5, height: 0.5 }
  assert.deepEqual(sent, [{ at: 0, region }])
  control.show(region)
  for (const cancel of [control.cancel, stage.onpointercancel, stage.onlostpointercapture]) {
    stage.onpointerdown(b)
    stage.onpointermove(a)
    cancel(b)
    stage.onpointerup(a)
    stage.onclick(a)
    assert.equal(stage.box.hidden, false)
    assert.equal(control.active, false)
  }
  stage.onpointerdown({ ...a, target: {} })
  stage.onpointerup(b)
  stage.onclick(b)
  assert.equal(sent.length, 1)
  stage.onpointerdown(a)
  stage.onpointerup(a)
  stage.onclick(a)
  assert.deepEqual(sent[1], { at: 0, region: undefined })
})

test('原视频回溯到 Blender 项目帧，字幕按剪点拆分，不误标独立叠加素材', () => {
  const p = {
    studio: true,
    rate: '25/1',
    frames: 50,
    videoResult: {
      file: 'cut.mp4',
      blender: { file: 'scene.blend', fps: 50, frameStart: 100, offsetSeconds: -1 },
    },
    tracks: [{ id: 'v1' }, { id: 'v2' }, { id: 'sub' }],
    assets: [
      { id: 'main', kind: 'video' },
      { id: 'other', kind: 'video' },
    ],
    clips: [
      { id: 'a', track: 'v1', asset: 'main', name: 'A', at: 0, from: 50, frames: 25 },
      { id: 'b', track: 'v1', asset: 'main', name: 'B', at: 25, from: 100, frames: 25 },
      { id: 'v', track: 'v2', asset: 'other', name: 'V', at: 0, from: 0, frames: 50 },
      { id: 'c', track: 'sub', type: 'caption', name: 'C', at: 20, from: 0, frames: 10 },
    ],
  }
  const [caption, overlay, primary] = references(selection(p, { c: null, v: null, b: [25, 28] })).map(
    (block) => JSON.parse(block.text).cocut
  )
  assert.equal(overlay.videoResult, undefined)
  assert.equal(caption.videoResult, undefined)
  assert.deepEqual(
    caption.sources.map((i) => i.videoResult.blender.start),
    [190, 250]
  )
  assert.deepEqual(
    [primary.videoResult.blender.start, primary.videoResult.blender.endExclusive],
    [250, 255]
  )
  assert.equal(primary.sourceTime, '00:04.000 – 00:04.120')
  const { blender } = selection(p, {}, 25).items[0].videoResult
  assert.deepEqual([blender.start, blender.endExclusive], [250, 251])
})

test('本地 MCP 仅返回所选画面，侧车路径不出现在输入框，损坏的映射不妨碍打开', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'cocut-region-'))
  const project = randomUUID()
  const dir = join(tmp, '.cocut', project)
  const cache = join(tmp, 'cache')
  const old = process.env.COCUT_STUDIO_CACHE
  process.env.COCUT_STUDIO_CACHE = cache
  const client = new Client({ name: 'region-test', version: '1' })
  t.after(async () => {
    if (old === undefined) delete process.env.COCUT_STUDIO_CACHE
    else process.env.COCUT_STUDIO_CACHE = old
    await client.close()
    await rm(tmp, { recursive: true, force: true })
  })
  const put = (file, data) => writeFile(join(dir, file), JSON.stringify(data))
  const meta = { frames: 4, rate: '25/1', width: 160, height: 80 }
  const snapshot = join(tmp, 'snapshot.mp4')
  await mkdir(join(dir, 'v1'), { recursive: true })
  await writeFile(snapshot, 'video')
  await put('project.json', { version: 1, name: '测试', path: snapshot, size: 5 })
  await put('analysis.json', { meta: { ...meta, frames: 100 } })
  await put('library.json', { items: [] })
  await put('v1/edit.json', { ...meta, spans: [{ at: 0, from: 50, to: 54 }] })
  await put('v1/verification.json', { video: meta })
  await encode([
    '-f',
    'lavfi',
    '-i',
    'color=red:s=160x80:r=25,drawbox=x=80:y=0:w=80:h=80:c=blue:t=fill',
    '-frames:v',
    4,
    '-pix_fmt',
    'yuv420p',
    join(dir, 'v1/cut.mp4'),
  ])
  const sidecar = {
    schema: 1,
    path: join(tmp, 'source.mp4'),
    blender: { path: join(tmp, 'source.blend'), fps: 30, frameStart: 1, offsetSeconds: 0.5, shot: 'A1' },
  }
  await put('video-result.json', sidecar)
  const region = { x: 0.5, y: 0.25, width: 0.5, height: 0.5 }
  await studioScope.run(dir, async () => {
    const { p, videoResult } = await studio()
    assert.deepEqual(videoResult, sidecar)
    assert.ok(!JSON.stringify(p).includes(tmp))
    const s = await studioFocus({ project, frame: 0, revision: 1, region })
    assert.equal((await studioSelection()).selectionId, s.selectionId)
    const [ref] = references(s)
    assert.ok(!ref.text.includes(tmp))
    const [item] = JSON.parse(ref.text).cocut.items
    assert.equal(item.videoResult.file, 'source.mp4')
    assert.equal(item.videoResult.blender.file, 'source.blend')
    assert.equal(item.videoResult.blender.start, 76)
    assert.equal(item.sourceTime, '00:02.000 – 00:02.040')
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [join(import.meta.dirname, '../mcp.js')],
        env: { COCUT_STUDIO_PROJECT: dir, COCUT_STUDIO_CACHE: cache, COCUT_LAB_HOME: tmp },
      })
    )
    const answer = await client.callTool({
      name: 'cocut_lab_selection',
      arguments: { project, selectionId: s.selectionId },
    })
    const [text, picture] = answer.content
    assert.deepEqual(JSON.parse(text.text).frame.region, normalizedRegion(region))
    const image = await loadImage(Buffer.from(picture.data, 'base64'))
    assert.deepEqual([image.width, image.height], [80, 40])
    const ctx = createCanvas(80, 40).getContext('2d')
    ctx.drawImage(image, 0, 0)
    const [r, , b] = ctx.getImageData(10, 20, 1, 1).data
    assert.ok(r < 20 && b > 230)
    await put('video-result.json', { ...sidecar, blender: { ...sidecar.blender, fps: 0 } })
    assert.equal((await studio()).videoResult, undefined)
    assert.deepEqual((await studioSelection()).items, [])
    assert.equal(await readFile(snapshot, 'utf8'), 'video')
  })
})
