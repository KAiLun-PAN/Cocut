import test from 'node:test'
import assert from 'node:assert/strict'
import { studio, studioFocus, studioSelection } from '../studio.js'
import { reportActivity, activeReports, renderActivity } from '../activity.js'
import { eventPoint } from '../recording.js'
import { updatePlan, reportedHands, revisionPlan } from '../web/crew.js'
import { assemblyPlan, swarmGestures, actionSampler, avoidInspector } from '../web/swarm.js'
import { pathPoint } from '../../public/motion.js'
import paths from '../../public/motion.json' with { type: 'json' }
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, rm, readFile, writeFile, readdir } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

test('回放光标用成片位置，不把原片剪点或未匹配素材映射到其他轨道', () => {
  const p = {
    rate: '30/1',
    clips: [
      { track: 'v1', at: 0, id: 's1', frames: 30 },
      { track: 'sub', at: 15, frames: 8, id: 'c1' },
    ],
  }
  const a = eventPoint(p, { action: 'splice', time: 21, span: { at: 0 } })
  const b = eventPoint(p, { action: 'place', time: 0.5 })
  assert.equal(a.at, 0)
  assert.equal(b.at, 15)
  assert.equal(eventPoint(p, { action: 'asset', layer: { id: 'gone' } }), undefined)
  const plan = assemblyPlan({ ...p, assets: [] }, [a, b], paths)
  assert.ok(plan.clips.every((r, i) => i === 0 || r.delay > plan.clips[i - 1].delay))
  assert.deepEqual(
    plan.clips.map((r) => r.event),
    [a, b]
  )
  assert.ok(plan.clips[1].until < plan.clips[0].until)
})
test('原始点击节奏映射到单一时间轴，所有轨道从左向右推进', () => {
  const clips = Array.from({ length: 132 }, (_, i) => ({ id: String(i), at: i, frames: 1 }))
  const clock = paths
    .filter((r) => r[0] === 'timeline')
    .flatMap((r) => r[3].flatMap((k, i, all) => (k[4] === 'c' ? [all[i - 1][0]] : [])))
    .sort((a, b) => a - b)
  const plan = assemblyPlan({ clips, assets: [] }, [], paths)
  assert.equal(paths.length, 28)
  assert.equal(clock.length, 132)
  assert.ok(plan.clips.every((r, i) => i === 0 || r.delay === plan.clips[i - 1].until))
  assert.ok(plan.clips.at(-1).until + 520 < plan.end)
  const constant = assemblyPlan({ clips, assets: [] }, [], [])
  assert.notEqual(plan.clips[45].delay, constant.clips[45].delay)
})
test(
  '真实工程两路并发进度，上报、越界保护、过期与收尾均不改变工程或选区',
  { skip: !process.env.COCUT_TEST_BOUND },
  async (t) => {
    const tmp = await mkdtemp(join(tmpdir(), 'crew-'))
    process.env.COCUT_STUDIO_CACHE = tmp
    t.after(async () => {
      delete process.env.COCUT_STUDIO_CACHE
      await rm(tmp, { recursive: true, force: true })
    })
    const ctx = await studio(),
      { p, dir } = ctx
    const original = await readFile(join(dir, 'project.json'), 'utf8')
    const layer = p.clips.find(
      (c) =>
        c.track === 'v2' &&
        c.asset &&
        p.clips.some(
          (q) => q.track === 'sub' && Math.min(c.at + c.frames, q.at + q.frames) - Math.max(c.at, q.at) >= 5
        )
    )
    const line = p.clips.find(
      (q) =>
        q.track === 'sub' &&
        Math.min(layer.at + layer.frames, q.at + q.frames) - Math.max(layer.at, q.at) >= 5
    )
    const start = Math.max(layer.at, line.at),
      end = Math.min(layer.at + layer.frames, line.at + line.frames)
    const s = await studioFocus({
      project: p.id,
      revision: p.version,
      picks: { [line.id]: [start, end], [layer.id]: [start, end] },
    })
    const rows = [layer.id, line.id].map((clip, i) => ({
      clip,
      project: p.id,
      version: p.version,
      selectionId: s.selectionId,
      actor: ['动效', '字幕'][i],
      label: '测试',
      frame: start + 1 + i,
      progress: 0.5,
    }))
    await reportActivity({ ...rows[0], operation: 'place' })
    assert.equal((await activeReports(ctx))[0].pickup, layer.asset)
    await assert.rejects(reportActivity({ ...rows[1], operation: 'place' }))
    await reportActivity({ ...rows[0], operation: 'generate' })
    assert.equal((await activeReports(ctx))[0].pickup, undefined)
    await Promise.all(rows.map(reportActivity))
    assert.deepEqual((await activeReports(ctx)).map((r) => r.track).sort(), ['sub', 'v2'])
    await assert.rejects(reportActivity({ ...rows[0], frame: end }))
    await assert.rejects(reportActivity({ ...rows[0], selectionId: randomUUID() }))
    await assert.rejects(reportActivity({ ...rows[0], clip: 's8' }))
    await reportActivity({ ...rows[0], done: true })
    assert.equal((await activeReports(ctx)).length, 1)
    const folder = join(ctx.cache, 'activity')
    const path = join(folder, (await readdir(folder))[0])
    await writeFile(path, JSON.stringify({ ...rows[1], updated: Date.now() - 20000 }))
    assert.equal((await activeReports(ctx)).length, 0)
    assert.deepEqual(await studioSelection(), JSON.parse(JSON.stringify(s)))
    assert.equal(await readFile(join(dir, 'project.json'), 'utf8'), original)
  }
)

test('素材入轨沿用真实素材版本，每个主视频剪点单独取段', () => {
  const p = {
    rate: '30/1',
    clips: [
      { track: 'v1', at: 0, id: 's0', asset: 'main', frames: 50 },
      { track: 'v1', at: 50, id: 's1', asset: 'main', frames: 50 },
      { track: 'v2', at: 20, id: 'graphics', asset: 'logo-v4', frames: 20 },
      { track: 'sub', at: 20, id: 'line', frames: 20 },
    ],
  }
  const rows = [
    { action: 'splice', span: { at: 0 } },
    { action: 'splice', span: { at: 50 } },
    { action: 'asset', layer: { id: 'graphics' } },
    { action: 'place', time: 20 / 30 },
  ].map((e) => eventPoint(p, e))
  assert.deepEqual(
    rows.map((r) => r.pickup),
    ['main', undefined, 'logo-v4', undefined]
  )
  const primary = assemblyPlan({ ...p, assets: [{ id: 'main' }] }, rows, paths).clips.filter(
    (c) => c.clip.track === 'v1'
  )
  assert.ok(primary[0].lift > 0 && primary[1].delay > primary[0].delay)
  assert.ok(primary[1].lift < primary[1].delay && primary[1].lift > primary[0].delay)
})

test('剪辑和撤销目标沿用实际帧范围，编码进度独立，未上报的轨道不显示为工作中', async () => {
  const { editTargets, renderActivity } = await import('../activity.js')
  const p = { frames: 500 }
  const s = {
    items: [
      { clip: 'cap', trackId: 'sub', type: 'caption', timeline: { start: 7, endExclusive: 25 } },
      { clip: 'logo', trackId: 'v2', type: 'motion', timeline: { start: 120, endExclusive: 155 } },
    ],
  }
  const targets = editTargets(p, s, [{ id: 'logo', values: { opacity: 0.35 } }])
  const agents = renderActivity(p, { action: 'render', label: '导出 50%', frame: 252 }, targets)
  assert.deepEqual(
    agents.map((a) => [a.track, a.actor, a.at]),
    [
      ['ruler', '渲染', 252],
      ['v2', '不透明度 35%', 120],
    ]
  )
  assert.equal(agents[1].end, 155)
  assert.equal(agents[0].progress, 0.5)
  assert.equal(editTargets(p, null, null, { targets })[0].actor, '撤销')
  assert.equal(renderActivity(p, { action: 'verified' })[0].actor, '校验')
})

test('首次从空轨逐个出现，素材先于落轨，缺少记录的音效点也会出现', () => {
  const p = {
    frames: 100,
    assets: [{ id: 'portrait' }],
    clips: [
      { id: 'v', at: 0 },
      { id: 'title', at: 12 },
      { id: 'sfx', at: 36 },
    ],
  }
  const main = { actor: '主剪', clip: 'v', pickup: 'portrait' }
  const plan = assemblyPlan(p, [main, main, { actor: '图文', clip: 'title' }], paths)
  assert.equal(plan.clips.filter((c) => c.event).length, 2)
  assert.equal(plan.clips.length, 3)
  assert.ok(plan.assets[0].delay < plan.clips[0].lift)
  assert.ok(plan.clips[0].lift < plan.clips[0].delay)
  assert.ok(plan.clips.every((r) => r.delay > 0 && r.delay < plan.end))
})

test('局部修改与撤销只显示中段，不重播两边、重复取素材或扫过整轨', () => {
  const layer = { id: 'v', at: 100, frames: 90, asset: 'a', track: 'v2' }
  const p = {
    assets: [{ id: 'a' }, { id: 'score', file: 'score-v8.wav' }],
    clips: [layer, { id: 'untouched', track: 'sub', at: 7, frames: 16 }],
  }
  const next = {
    assets: [p.assets[0], { id: 'score', file: 'score-v9.wav' }],
    clips: [
      { ...layer, id: 'left', frames: 30 },
      { ...layer, at: 130, frames: 30, opacity: 0.4 },
      { ...layer, at: 160, from: 60, id: 'right', frames: 30 },
      p.clips[1],
    ],
  }
  for (const [a, b] of [
    [p, next],
    [next, p],
  ]) {
    const plan = updatePlan(a, b, ['v'])
    assert.deepEqual(plan.assets, [])
    assert.deepEqual(updatePlan(a, b), plan)
    assert.deepEqual(
      plan.updates.map((u) => [u.clip, u.start, u.end, u.pickup]),
      [['v', 130, 160, undefined]]
    )
  }
  assert.deepEqual(updatePlan(p, p, ['v']).updates, [])
})

test('同轨多处变化逐一显示，只拖动新素材', () => {
  const p = {
    assets: [{ id: 'a' }],
    clips: [
      { id: '1', track: 'sub', text: 'a' },
      { id: '2', track: 'sub', text: 'b' },
      { id: '3', track: 'video', asset: 'a' },
    ],
  }
  const next = {
    assets: [...p.assets, { id: 'b' }],
    clips: [
      { ...p.clips[0], text: 'c' },
      { ...p.clips[1], text: 'd' },
      p.clips[2],
      { id: '4', track: 'video', asset: 'b' },
    ],
  }
  const plan = updatePlan(p, next)
  assert.deepEqual(plan.assets, ['b'])
  assert.deepEqual(
    plan.updates.map((u) => [u.clip, u.pickup]),
    [
      ['1', undefined],
      ['2', undefined],
      ['4', 'b'],
    ]
  )
})

test(
  '真实工程从零组装，只显示已记录的动作，关联字幕和图文同帧出现',
  { skip: !process.env.COCUT_TEST_BOUND },
  async () => {
    const {
      state: { p, replay },
    } = await studio()
    const before = structuredClone(p)
    const plan = assemblyPlan(p, replay, paths)
    assert.equal(plan.clips.length, p.clips.length)
    assert.ok(plan.clips.every((c) => c.delay > 0 && c.delay < plan.end))
    const title = plan.clips.find((c) => c.clip.track === 'title')
    if (title) {
      const sub = plan.clips.find((c) => c.clip.track === 'sub' && c.clip.at === title.clip.at)
      assert.equal(title.delay, sub.delay)
    }
    for (const item of plan.clips.filter((item) => item.lift != null)) {
      assert.ok(item.delay > item.lift)
      const source = item.event?.pickup || item.clip.asset
      if (source) assert.ok(plan.assets.find((a) => a.id === source).delay < item.lift)
    }
    const ruler = { x: 138, y: 900, width: 1210, height: 30 }
    const lanes = p.tracks.map((t, i) => ({ ...ruler, y: 930 + i * 48, height: 48 }))
    const cards = new Map(
      p.assets.map((a, i) => [
        a.id,
        { rect: { x: 16 + (i % 2) * 128, y: 118 + Math.floor(i / 2) * 110, width: 116, height: 72 } },
      ])
    )
    const blocks = new Map()
    for (const { clip: c } of plan.clips) {
      const lane = lanes[p.tracks.findIndex((t) => t.id === c.track)]
      const box = {
        x: lane.x + (lane.width * c.at) / p.frames,
        y: lane.y + 3,
        width: Math.max(1, (lane.width * c.frames) / p.frames - 1),
        height: lane.height - 6,
      }
      blocks.set(c.id, box)
    }
    const jobs = swarmGestures(plan, { blocks, cards })
    const sample = actionSampler(jobs, pathPoint)
    const eventIds = new Set(replay.map((r) => r.clip))
    const cues = p.clips.filter((c) => c.track === 'sfx' && c.metadata.trigger)
    if (p.clips.some((c) => c.track === 'score' && eventIds.has(c.id))) {
      for (const cue of cues) eventIds.add(cue.id)
    }
    assert.deepEqual(new Set(jobs.map((j) => j.key)), eventIds)
    assert.ok(jobs.every((j) => j.agent && j.role && !/[A-F0-9·%]/.test(j.agent)))
    const ordered = [...plan.clips].sort((a, b) => a.clip.at - b.clip.at)
    assert.ok(ordered.every((item, i) => !i || item.delay >= ordered[i - 1].delay))
    const departed = new Set()
    let lastHands = []
    const visible = new Set()
    assert.deepEqual(sample(0), [])
    assert.deepEqual(sample(plan.end), [])
    for (let ms = 0; ms < plan.end; ms += 1000 / 60) {
      const hands = sample(ms)
      assert.equal(new Set(hands.map((h) => h.id)).size, hands.length)
      for (const prev of lastHands) {
        if (!hands.some((h) => h.id === prev.id)) {
          assert.equal(prev.kind, 'exit')
          assert.ok(prev.x < 0 || prev.x > 1348)
          departed.add(prev.id)
        }
      }
      assert.ok(hands.every((h) => !departed.has(h.id)))
      lastHands = hands
      for (const h of hands) {
        assert.ok(jobs.includes(h.job))
        if (h.u != null) visible.add(h.job)
      }
    }
    assert.equal(visible.size, jobs.length)
    for (const j of jobs) {
      const h = sample(j.start + 0.000001).find((h) => h.job === j)
      assert.ok(h && Math.hypot(h.x - j.a[0], h.y - j.a[1]) < 1, j.key)
      {
        const landing = sample(j.end - 0.000001).find((h) => h.job === j)
        assert.ok(Math.hypot(landing.x - j.b[0], landing.y - j.b[1]) < 1)
      }
    }
    assert.deepEqual(p, before)
  }
)

test('三种窗口下拖动素材绕开右栏，到达指定片段后收起', () => {
  for (const [width, height, side] of [
    [1350, 1280, 284],
    [760, 780, 182],
    [565, 680, 142],
  ]) {
    const exclusion = { left: width - side, bottom: height - 260, width: side }
    const job = {
      track: 'v2',
      start: 300,
      end: 950,
      a: [40, 130],
      b: [width - 64, height - 108],
      bend: -0.095,
      tile: {},
    }
    const sample = actionSampler([job], pathPoint)
    for (let ms = 0; ms <= 1200; ms += 5) {
      for (const h of sample(ms)) {
        const { x, y } = avoidInspector(h, exclusion)
        assert.ok(x + 22 <= exclusion.left || y >= exclusion.bottom)
      }
    }
    assert.equal(sample(100)[0].kind, 'enter')
    assert.equal(sample(1200)[0].kind, 'exit')
    assert.ok(sample(1469)[0].x > width)
    assert.deepEqual(sample(1470), [])
    const h = sample(950)[0]
    assert.deepEqual([h.x, h.y], job.b)
  }
})
test('缩放滚动后只用可见片段的实际边界，保留右栏下方的轨道落点', () => {
  const block = { x: 1210, y: 942, width: 56, height: 40 }
  const rects = { cards: new Map(), blocks: new Map([['visible', block]]) }
  const clips = ['visible', 'hidden'].map((id) => ({
    clip: { id, track: 'v2', at: 0, frames: 30 },
    event: { actor: '动效' },
    delay: 1000,
  }))
  const jobs = swarmGestures({ clips, end: 15750 }, rects)
  assert.equal(jobs.length, 1)
  assert.deepEqual(jobs[0].a, [1210, 962])
  assert.deepEqual(avoidInspector({ x: 1210, y: 962 }, { left: 1066, bottom: 920, width: 284 }), {
    x: 1210,
    y: 962,
  })
})

test('相邻动作由同一光标接力，长间隔前飞出屏幕', () => {
  const task = { track: 'sub', start: 300, end: 450, a: [100, 680], b: [150, 680], bend: 0 }
  const next = { ...task, start: 560, end: 700, a: [180, 680], b: [205, 680] }
  const sample = actionSampler([next, task, { ...task, start: 1900, end: 2000 }], pathPoint)
  assert.deepEqual(actionSampler([], pathPoint)(600), [])
  assert.equal(sample(505).length, 1)
  assert.ok(sample(505)[0].x > 150 && sample(505)[0].x < 180)
  assert.deepEqual(sample(1300), [])
  assert.equal(sample(1901).length, 1)
})
test('编码、审阅、已完成任务不产生实时光标，两个 Agent 根据真实上报定位', () => {
  const a = {
    selectionId: 'sel',
    actor: '字幕',
    label: '校对',
    clip: 'line',
    track: 'sub',
    at: 16,
    progress: 0.43,
  }
  const b = { ...a, actor: '动效', label: '生成动画', track: 'v2', clip: 'request', at: 20 }
  const render = [
    { track: 'ruler', actor: '渲染' },
    { clip: 'line', track: 'sub', actor: '改字幕' },
  ]
  assert.deepEqual(reportedHands(render), [])
  assert.deepEqual(reportedHands([...render, a, b]), [a, b])
  assert.deepEqual(
    reportedHands([
      { ...a, done: true },
      { ...b, review: true },
    ]),
    []
  )
})

test('连续 90 条字幕允许多手并行，同名同色，未记录片段不分配动作', () => {
  const clips = Array.from({ length: 91 }, (_, i) => ({
    track: 'sub',
    id: 'c' + i,
    name: '字幕 ' + i,
    text: '文本' + i,
    frames: 10,
    at: 10 * i,
  }))
  const rows = clips.slice(0, -1).map((c) => ({ track: 'sub', actor: '字幕', clip: c.id }))
  const plan = assemblyPlan({ assets: [], clips, frames: 910 }, rows, paths)
  const blocks = new Map(clips.map((c) => [c.id, { x: c.at + 135, width: 10, height: 40, y: 770 }]))
  const jobs = swarmGestures(plan, { blocks, cards: new Map() })
  assert.equal(jobs.length, 90)
  const sample = actionSampler(jobs, pathPoint)
  const seen = new Set()
  let peak = 0
  for (let t = 0; t < plan.end; t += 16) {
    const hands = sample(t)
    peak = Math.max(peak, hands.length)
    for (const { job } of hands) {
      assert.equal(job.agent, '字幕')
      seen.add(job.key)
    }
  }
  assert.ok(peak >= 4 && peak < 16)
  assert.deepEqual(seen, new Set(rows.map((r) => r.clip)))
})
test('音效点来自实际混音并按帧定位，原片取段使用素材帧坐标', () => {
  const p = {
    studio: true,
    frames: 100,
    assets: [{ id: 'main', frames: 200 }],
    clips: [
      { id: 'score', asset: 'score', track: 'score', at: 0, frames: 100 },
      { id: 'cue', track: 'sfx', metadata: { trigger: true }, at: 29, name: 'chime', frames: 1 },
      { id: 'shot', track: 'v1', asset: 'main', from: 100, at: 20, frames: 40, name: '镜头 2' },
    ],
  }
  const rows = [
    { clip: 'score', actor: '配乐' },
    { clip: 'shot', actor: '主剪' },
  ]
  const rects = {
    blocks: new Map([
      ['score', { x: 150, y: 700, width: 500, height: 32 }],
      ['shot', { x: 180, y: 600, width: 400, height: 32 }],
    ]),
    cards: new Map([['main', { rect: { x: 30, y: 90, width: 100, height: 50 } }]]),
    lanes: new Map([['score', { x: -100, width: 1000 }]]),
  }
  const jobs = swarmGestures(assemblyPlan(p, rows, paths), rects)
  const cue = jobs.find((j) => j.key === 'cue')
  assert.equal(cue.a[0], 190)
  assert.equal(cue.agent, '音效')
  const cut = jobs.find((j) => j.key === 'shot')
  assert.equal(jobs.filter((j) => j.key === 'shot').length, 1)
  assert.equal(cut.a[0], 80)
  assert.deepEqual(cut.range, { asset: 'main', from: 0.5, to: 0.7 })
  assert.deepEqual(cut.b, [180, 616])
  const sample = actionSampler(jobs, pathPoint)
  const hands = [0.001, 0.5, 0.999].map((k) =>
    sample(cut.start + (cut.end - cut.start) * k).find((h) => h.job === cut)
  )
  assert.ok(hands.every((h) => h.kind === 'work' && h.job.agent === '主剪' && h.id === hands[0].id))
  assert.ok(hands[1].y > cut.a[1] && hands[1].y < cut.b[1])
  rects.lanes.get('score').x = -200
  assert.ok(!swarmGestures(assemblyPlan(p, rows, paths), rects).some((j) => j.key === 'cue'))
  assert.deepEqual(swarmGestures(assemblyPlan(p, [], paths), rects), [])
})

test('同轨两处修改保留两段真实区间，编码指针不产生额外 Agent', () => {
  const targets = [
    { track: 'v2', clip: 'a', start: 12, end: 22, at: 12 },
    { track: 'v2', clip: 'b', start: 60, end: 66, at: 60 },
  ]
  const rows = renderActivity({ frames: 100 }, { action: 'render', label: '导出 55%' }, targets)
  assert.deepEqual(rows.slice(1), targets)
  assert.deepEqual(reportedHands(rows), [])
})

test('一个动作只使用对应的素材，取段、角色和落点都有来源', () => {
  const clip = { id: 'tile', track: 'v2', at: 20, frames: 15, asset: 'poster', name: '深度图' }
  const p = { rate: '25/1', frames: 60, assets: [{ id: 'poster' }], clips: [clip] }
  const event = eventPoint(p, { role: 'vision', action: 'asset', layer: { id: 'tile' } })
  const plan = assemblyPlan(p, [event], paths)
  const rects = {
    blocks: new Map([['tile', { x: 215, y: 680, width: 65, height: 42 }]]),
    cards: new Map([['poster', { rect: { x: 12, y: 40, width: 130, height: 80 } }]]),
  }
  const [job] = swarmGestures(plan, rects)
  assert.equal(job.role, 'vision')
  assert.equal(job.agent, '动效')
  assert.equal(job.key, clip.id)
  assert.equal(job.tile, rects.cards.get('poster'))
  assert.deepEqual(job.b, [215, 701])
  assert.equal(job.end, plan.clips[0].delay)
})

test('局部改字只搬运改动句，保留其他片段，手离开前保持完整轨迹', () => {
  const p = {
    clips: [
      { id: 'line', track: 'sub', text: '原句', at: 500, frames: 50 },
      { id: 'still', track: 'sub', at: 555, frames: 40 },
    ],
    frames: 610,
    assets: [],
  }
  const next = structuredClone(p)
  next.clips[0].text = '新句'
  const plan = revisionPlan(next, updatePlan(p, next, ['line']).updates)
  const rects = {
    blocks: new Map(p.clips.map((c) => [c.id, { x: c.at, y: 500, width: 40, height: 32 }])),
    stage: { x: 150, y: 40, width: 570, height: 345 },
    cards: new Map(),
  }
  const jobs = swarmGestures(plan, rects)
  assert.equal(jobs.length, 1)
  const [j] = jobs
  assert.equal(j.agent, '字幕')
  assert.equal(j.text, '新句')
  assert.equal(j.key, 'line')
  const sample = actionSampler(jobs, pathPoint, { width: 900, height: 680 })
  const mid = sample((j.start + j.end) / 2)[0]
  assert.ok(mid.y > j.a[1] && mid.y < j.b[1])
  assert.deepEqual([sample(j.end)[0].x, sample(j.end)[0].y], j.b)
  assert.ok(sample(j.end + 510)[0].x > 900)
  assert.deepEqual(sample(plan.end), [])
})
test('每次取片都有真实素材来源，落下后下一段可以在同轨并行', () => {
  const p = {
    frames: 1200,
    assets: [{ id: 'main', frames: 1500 }],
    clips: [0, 8, 16, 24].map((at, i) => ({
      id: 'shot' + i,
      track: 'v1',
      at,
      from: i * 20,
      frames: 8,
      asset: 'main',
    })),
  }
  const rows = p.clips.map((c) => ({ clip: c.id, track: c.track, actor: '主剪' }))
  const plan = assemblyPlan(p, rows, paths)
  const rects = {
    bin: {},
    blocks: new Map(p.clips.map((c) => [c.id, { x: 132 + c.at, y: 550, width: c.frames, height: 35 }])),
    cards: new Map([['main', { rect: { x: 12, y: 80, width: 126, height: 80 } }]]),
  }
  const jobs = swarmGestures(plan, rects)
  assert.equal(jobs.length, 5)
  assert.equal(jobs[0].agent, '选材')
  const work = jobs.filter((j) => j.track === 'v1')
  assert.equal(work.length, 4)
  assert.ok(
    work.every((j) => j.tile === rects.cards.get('main') && j.start > jobs[0].end && j.b[0] === 132 + j.at)
  )
  const busy = actionSampler(jobs, pathPoint)(1390).filter((h) => h.kind === 'work')
  assert.equal(busy.length, 4)
  assert.equal(new Set(busy.map((h) => h.id)).size, 4)
  assert.equal(new Set(busy.map((h) => h.tone)).size, 1)
})

test('独立成片只导入一次，落轨后结束短回放', () => {
  const p = {
    videoResult: { file: 'a.mp4' },
    frames: 24,
    assets: [{ id: 'a', frames: 24 }],
    clips: [{ id: 's0', track: 'v1', asset: 'a', at: 0, from: 0, frames: 24 }],
  }
  const plan = assemblyPlan(p, [{ clip: 's0', actor: '剪辑' }], paths)
  assert.equal(plan.assets.length, 1)
  assert.equal(plan.clips.length, 1)
  assert.ok(plan.assets[0].delay < plan.clips[0].lift && plan.clips[0].delay < plan.end && plan.end < 4000)
  assert.equal(plan.clips[0].event.actor, '剪辑')
})

test('场景文字变更沿用原片段，只让光标落在实际更新的画面上', () => {
  const clips = ['intro', 'card'].map((id, i) => ({ id, track: 'v2', at: i * 25, frames: 25 }))
  const before = { assets: [], clips, edit: { liteScene: "scene('card',{clip:'card'},[text('旧')])" } }
  const after = { ...before, edit: { liteScene: "scene('card',{clip:'card'},[text('新')])" } }
  const plan = updatePlan(before, after, ['card'])
  assert.deepEqual(
    plan.updates.map((c) => c.clip),
    ['card']
  )
  assert.deepEqual(plan.assets, [])
  assert.equal(updatePlan(after, after, ['card']).updates.length, 0)
  assert.equal(updatePlan(before, after, []).updates.length, 0)
})
