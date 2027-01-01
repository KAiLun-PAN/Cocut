import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'

// No host registration, playback, export or writes to installed project state.
const root = await mkdtemp(join(tmpdir(), 'cocut-scene-'))
after(() => rm(root, { recursive: true, force: true }))
process.env.COCUT_LAB_HOME = join(root, 'state')
process.env.COCUT_STUDIO_CACHE = join(root, 'state/cache')
const { plan } = await import('../../lib/edit.js')
const { save, studio, studioFocus, studioScope, studioSelection } = await import('../studio.js')
const { manualOptions } = await import('../manual.js')
const { commitStudio, fingerprint, studioStatus, submitManual, scopedOptions } =
  await import('../writeback.js')
const { sceneFromAgent, sceneFromPage } = await import('../scene-store.js')

const { controlsFromAgent, loadControls, controlFile } = await import('../control-store.js')
const scene = `scene('三招回顾', {clip:'s0'}, [
  text('先看小样', {id:'tip', x:0.45}),
  rect({id:'panel', x:0.5, y:0.5}),
])
scene('最后一招', {clip:'s1'}, [text('运镜', {id:'motion'})])
control('透明度', {value:0.7, drive:['tip.opacity']})`
const changed = scene.replace('先看小样', '先预览，再出片')
const read = async (file) => JSON.parse(await readFile(file, 'utf8'))
async function fixture(run, music = 'off') {
  const project = randomUUID()
  const dir = join(root, '.cocut', project)
  const path = join(root, project + '.mp4')
  await writeFile(path, 'stub')
  const analysis = {
    meta: { audio: 'aac', frames: 100, fps: 25, rate: '25/1', duration: 4, width: 1280, height: 720 },
    cues: [],
    retakes: [],
  }
  const options = {
    mode: 'manual',
    style: 'plain',
    music,
    sfx: false,
    camera: 'fixed',
    primary: [
      { id: 's0', from: 0, to: 60 },
      { id: 's1', from: 60, to: 100 },
    ],
  }
  const edit = plan(analysis, options)
  const change = {
    project,
    version: 1,
    previous: 0,
    past: [],
    future: [],
    changed: [],
    fingerprint: fingerprint(options),
  }
  for (const [key, value] of Object.entries({
    project: { name: '草稿', size: 4, path, version: 1, draft: true, baseVersion: 1 },
    analysis,
    library: { items: [] },
    'v1/options': options,
    'v1/edit': edit,
    'v1/change': change,
  }))
    await save(join(dir, key + '.json'), value)
  return studioScope.run(dir, () => run({ project, dir, edit }))
}

test('reads are inert, scene writes preserve the existing cut', () =>
  fixture(async ({ project, dir, edit }) => {
    const old = await sceneFromAgent({ project, action: 'read' })
    assert.deepEqual(
      old.clips.map((c) => c.id),
      ['s0', 's1']
    )
    assert.equal(old.code, '')
    assert.equal(old.revision, 1)
    assert.equal((await sceneFromPage({ project })).code, '')
    await assert.rejects(sceneFromPage({ project, code: scene }), /更新/)
    await assert.rejects(sceneFromAgent({ action: 'write', revision: 1, code: scene }), /工程/)
    await assert.rejects(sceneFromAgent({ action: 'write', project, revision: 1, code: 'invalid()' }), /行/)
    const made = await sceneFromAgent({ project, action: 'write', revision: 1, code: scene })
    assert.equal(made.revision, 2)
    const scope = { project, clip: 's0', version: 2 }
    assert.equal((await controlsFromAgent({ ...scope, action: 'read' })).mode, 'scene')
    await assert.rejects(
      controlsFromAgent({ ...scope, action: 'prepare', panel: { fields: [{ key: 'gain' }] } }),
      /场景面板/
    )
    assert.equal(made.author, 'ai')
    assert.deepEqual((await studio()).state.p.edit, { ...edit, liteScene: scene })
    assert.deepEqual(await read(join(dir, 'v1/edit.json')), edit)
    assert.equal((await read(join(dir, 'v2/options.json'))).liteScene, scene)
    assert.equal((await sceneFromPage({ project, base: 2, code: scene })).revision, 2)
    await assert.rejects(sceneFromPage({ project, base: 1, code: changed }), /更新/)
    const human = await sceneFromPage({ project, base: 2, code: changed })
    assert.equal(human.author, 'user')
    assert.deepEqual(human.changed, ['s0'])
    await assert.rejects(sceneFromAgent({ action: 'write', project, revision: 2, code: scene }), /更新/)
    assert.equal((await studioStatus(project)).version, 3)
    assert.equal((await commitStudio({ project, version: 3 }, 'undo')).author, 'user')
    assert.equal((await studio()).edit.liteScene, scene)
    assert.equal((await commitStudio({ project, version: 4 }, 'undo')).author, 'ai')
    assert.deepEqual((await studio()).edit, edit)
    await commitStudio({ project, version: 5 }, 'redo')
    await commitStudio({ project, version: 6 }, 'redo')
    assert.equal((await studio()).edit.liteScene, changed)
  }))

test('selection-scoped AI patch preserves a manual edit across ordinary timeline edits and undo', () =>
  fixture(async ({ project }) => {
    const moved = scene.replace('x:0.45', 'x:0.35')
    await sceneFromPage({ project, base: 1, code: moved })
    const focus = (picks) => studioFocus({ project, revision: 2, picks })
    const patch = (selectionId, edits) =>
      sceneFromAgent({ project, revision: 2, action: 'patch', selectionId, edits })
    const partial = await focus({ s0: [5, 25] })
    const edits = [{ id: 'tip', text: '先预览，再出片' }]
    await assert.rejects(patch(partial.selectionId, edits), /当前选中/)
    const full = await focus({ s0: null })
    // The earlier reference is still readable, and still only covers part of the clip.
    await assert.rejects(patch(partial.selectionId, edits), /当前选中/)
    await assert.rejects(patch(full.selectionId, [{ id: 'motion', text: '改错项' }]), /当前选中/)
    await assert.rejects(patch(full.selectionId, [{ id: 'tip', opacity: 0.8 }]), /控件/)
    const reply = await patch(full.selectionId, [...edits, { id: 'panel', rotate: -13, x: 0.3 }])
    assert.equal(reply.revision, 3)
    assert.equal(
      reply.code,
      changed.replace('x:0.45', 'x:0.35').replace('x:0.5, y:0.5', 'x:0.3, y:0.5, rotate: -13')
    )
    const { selectionId } = await studioFocus({ project, revision: 3, picks: { s1: null } })
    await submitManual({ project, version: 3, selectionId, edits: [{ id: 's1', values: { gain: 0.5 } }] })
    assert.equal((await studio()).edit.liteScene, reply.code)
    await assert.rejects(sceneFromPage({ project, base: 3, code: '' }), /更新/)
    await commitStudio({ project, version: 4 }, 'undo')
    assert.equal((await studio()).edit.liteScene, reply.code)
    assert.equal((await commitStudio({ project, version: 5 }, 'undo')).author, 'ai')
    assert.equal((await studio()).edit.liteScene, moved)
    await sceneFromPage({ project, base: 6, code: scene })
    assert.equal((await studioStatus(project)).redo, false)
  }))

test('a simultaneous Agent and GUI save has one winner and preserves the revision boundary', () =>
  fixture(async ({ project }) => {
    const results = await Promise.allSettled([
      sceneFromPage({ project, base: 1, code: scene }),
      sceneFromAgent({ project, revision: 1, action: 'write', code: changed }),
    ])
    const ok = results.filter((r) => r.status === 'fulfilled')
    assert.equal(ok.length, 1)
    assert.equal((await studio()).p.version, 2)
    assert.equal((await studio()).edit.liteScene, ok[0].value.code)
    await commitStudio({ project, version: 2 }, 'undo')
    assert.equal((await studio()).edit.liteScene, undefined)
  }))

test('frame element focus limits edits to referenced IDs and cannot authorize ordinary clip changes', () =>
  fixture(async ({ project }) => {
    await sceneFromPage({ project, base: 1, code: scene })
    await assert.rejects(
      studioFocus({ project, revision: 2, frame: 60, elements: ['tip'] }),
      /不在当前画面/
    )
    const focus = await studioFocus({ project, revision: 2, frame: 22, elements: ['tip'] })
    const scope = await sceneFromAgent({ project, action: 'read' })
    assert.equal(scope.selectionId, focus.selectionId)
    assert.deepEqual(scope.selection[0].lines, [2, 2])
    assert.deepEqual(
      scope.selection.map((e) => [e.id, e.start, e.endExclusive, e.text]),
      [['tip', 0, 60, '先看小样']]
    )
    const selectionId = focus.selectionId
    await assert.rejects(
      commitStudio({
        project,
        version: 2,
        selectionId,
        edits: [{ id: 's0', values: { gain: 0.25 } }],
      }),
      /画面元素/
    )
    const action = { project, revision: 2, action: 'patch', selectionId }
    await assert.rejects(sceneFromAgent({ ...action, edits: [{ id: 'panel', x: 0.1 }] }), /当前选中/)
    const result = await sceneFromAgent({ ...action, edits: [{ id: 'tip', text: '先预览，再出片' }] })
    assert.equal(result.code, changed)
    assert.equal(result.author, 'ai')
    assert.deepEqual((await sceneFromAgent({ project, action: 'read' })).selection, [])
    // The same reference serves a follow-up request on the version it produced.
    const again = await sceneFromAgent({ ...action, revision: 3, edits: [{ id: 'tip', text: '再改一次' }] })
    assert.equal(again.revision, 4)
    await assert.rejects(
      sceneFromAgent({
        ...action,
        revision: 4,
        selectionId: randomUUID(),
        edits: [{ id: 'tip', text: '过期' }],
      }),
      /选区/
    )
  }))

test('manual, ripple and partial splits never revert part of a scene to stale media', () => {
  const asset = randomUUID()
  const layer = { id: 'card', asset, track: 'v2', at: 5, from: 0, frames: 10, follow: true }
  const published = { layers: [layer], liteScene: "scene('card',{clip:'card'},[text('new')])" }
  const edit = { ...published, spans: [{ id: 'take', from: 0, to: 20, at: 0 }], frames: 20, captions: [] }
  const s = { published, edit, p: { tracks: [], assets: [{ id: 'main', frames: 20, kind: 'video' }] } }
  const select = (start = 5, endExclusive = 15) => ({
    items: [
      {
        clip: 'card',
        trackId: 'v2',
        asset,
        clipBounds: { start: 5, endExclusive: 15 },
        timeline: { start, endExclusive },
      },
    ],
  })
  const split = { type: 'split', at: 9 }
  const adjust = [{ id: 'card', values: { opacity: 0.5 } }]
  assert.throws(() => manualOptions(s, select(), split), /分割会丢失/)
  assert.throws(
    () => manualOptions(s, null, { type: 'insert', asset: 'main', track: 'v1', at: 9, from: 0, frames: 2 }),
    /分割会丢失/
  )
  assert.throws(() => scopedOptions(s, select(6, 9), adjust), /分割会丢失/)
  assert.equal(scopedOptions(s, select(), adjust).layers[0].opacity, 0.5)
  const ordinary = {
    ...s,
    edit: { ...edit, liteScene: scene },
    published: { ...published, liteScene: scene },
  }
  assert.equal(manualOptions(ordinary, select(), split).layers.length, 2)
  assert.equal(scopedOptions(ordinary, select(6, 9), adjust).layers.length, 3)
})

test('asset references are limited to the selected source frames and cannot authorize a timeline change', () =>
  fixture(async ({ project }) => {
    const assetPick = { id: 'main', from: 25, frames: 15 }
    const ref = await studioFocus({ project, revision: 1, assetPick })
    assert.deepEqual(ref.items, [])
    assert.equal(ref.asset.endExclusive, 40)
    assert.deepEqual((await studioSelection()).asset, ref.asset)
    await assert.rejects(studioFocus({ project, revision: 1, assetPick, picks: { s0: null } }), /不能同时/)
    await assert.rejects(
      commitStudio({
        project,
        version: 1,
        selectionId: ref.selectionId,
        edits: [{ id: 's0', values: { gain: 0.5 } }],
      }),
      /选区/
    )
  }))

const voice = {
  title: '旁白混音',
  fields: [{ key: 'gain', label: '人声', presets: [{ label: '轻声', value: 0.7 }] }],
}
test('control preferences use real fields, stay scoped to the selected asset and leave history unchanged', () =>
  fixture(async ({ project, dir }) => {
    const { selectionId } = await studioFocus({ project, revision: 1, picks: { s0: null } })
    const params = { project, clip: 's0', version: 1, selectionId }
    const config = { ...params, action: 'write', panel: voice }
    assert.deepEqual((await controlsFromAgent({ action: 'read', project, clip: 's0' })).keys, ['gain'])
    await assert.rejects(controlsFromAgent({ ...config, clip: 's1' }), /选区/)
    await assert.rejects(controlsFromAgent({ ...config, panel: { fields: [{ key: 'x' }] } }), /字段/)
    await assert.rejects(
      controlsFromAgent({
        ...config,
        panel: { fields: [{ key: 'gain', presets: [{ label: '大', value: 2.01 }] }] },
      }),
      /预设/
    )
    await assert.rejects(
      controlsFromAgent({ ...config, panel: { fields: [{ key: 'gain' }, { key: 'gain' }] } }),
      /重复/
    )
    await assert.rejects(controlsFromAgent({ ...config, panel: { fields: [], html: '<custom />' } }))
    await controlsFromAgent(config)
    const { p, cache } = await studio()
    assert.deepEqual(p.controls, { s0: voice })
    assert.ok(p.controlsStamp)
    const status = await studioStatus(project)
    assert.equal(status.controlsStamp, p.controlsStamp)
    assert.equal(status.undo, false)
    assert.equal((await read(join(dir, 'project.json'))).version, 1)
    const swapped = {
      clips: [
        { id: 's0', track: 'v1', asset: 'other' },
        { id: 's0', track: 'a2', asset: 'main' },
      ],
    }
    await loadControls(controlFile(cache), swapped)
    assert.equal(swapped.controls, undefined)
    await commitStudio({ project, version: 1, selectionId, edits: [{ id: 's0', values: { gain: 0.7 } }] })
    assert.deepEqual((await studio()).p.controls, { s0: voice })
    await assert.rejects(controlsFromAgent({ ...params, action: 'clear' }), /版本/)
    await assert.rejects(
      controlsFromAgent({ ...params, version: 2, selectionId: randomUUID(), action: 'clear' }),
      /选区/
    )
    // The reference taken before the edit still names the same clip.
    await controlsFromAgent({ ...params, version: 2, action: 'clear' })
    assert.equal((await studio()).p.controls, undefined)
    assert.equal((await studioStatus(project)).version, 2)
  }))

test('a music-only score accepts independent gain and never attenuates baked-in Foley', () =>
  fixture(async ({ project }) => {
    const score = async () => (await studio()).p.clips.find((c) => c.id === 'score')
    const selected = await studioFocus({ project, revision: 1, picks: { score: null } })
    assert.equal((await score()).gain, 1)
    assert.deepEqual((await controlsFromAgent({ project, clip: 'score', action: 'read' })).keys, [
      'music',
      'gain',
    ])
    const edits = [{ id: 'score', values: { gain: 0.35 } }]
    await submitManual({ project, version: 1, selectionId: selected.selectionId, edits })
    assert.equal((await score()).gain, 0.35)
    assert.equal((await studio()).edit.musicGain, 0.35)
    await commitStudio({ project, version: 2 }, 'undo')
    assert.equal((await score()).gain, 1)
    const mixed = { published: {}, edit: { storyboard: { sounds: [{ type: 'tap' }] } } }
    assert.throws(() => scopedOptions(mixed, selected, edits), /music/)
  }, 'talk'))

test('native editor and scoped MCP tools read and patch one shared saved project', () =>
  fixture(async ({ project, dir }) => {
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js')
    const client = new Client({ name: 'cocut-scene-test', version: '1' })
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [join(import.meta.dirname, '../mcp.js'), '--app'],
        env: {
          COCUT_STUDIO_PROJECT: dir,
          COCUT_LAB_HOME: process.env.COCUT_LAB_HOME,
          COCUT_STUDIO_CACHE: process.env.COCUT_STUDIO_CACHE,
        },
      })
    )
    try {
      const call = async (name, args) => {
        const res = await client.callTool({ name: 'cocut_lab_' + name, arguments: args })
        assert.ok(!res.isError, res.content[0].text)
        return JSON.parse(res.content[0].text)
      }
      const page = (route, params) =>
        call('editor', { route: 'studio-' + route, body: { project, ...params } })
      const user = await page('scene', { base: 1, code: scene })
      assert.equal(user.author, 'user')
      const { selectionId } = await page('focus', { revision: 2, picks: { s0: null } })
      const ref = await call('selection', { project, selectionId })
      assert.equal(ref.items[0].clip, 's0')
      await call('controls', {
        project,
        clip: 's0',
        version: 2,
        selectionId,
        action: 'write',
        panel: voice,
      })
      const status = await call('status', { project })
      assert.equal(status.version, 2)
      assert.equal(status.controlsStamp, (await studio()).p.controlsStamp)
      const latest = await call('scene', { project, action: 'read' })
      assert.equal(latest.selectionId, selectionId)
      await call('scene', {
        project,
        action: 'patch',
        revision: latest.revision,
        selectionId,
        edits: [{ id: 'tip', text: '先预览，再出片' }],
      })
      const saved = await page('scene', {})
      assert.equal(saved.code, changed)
      assert.equal(saved.revision, 3)
    } finally {
      await client.close()
    }
  }))

test('collaboration only marks affected clips when a scene is added or removed before another', () =>
  fixture(async ({ project }) => {
    const secondOnly = scene.slice(scene.indexOf("scene('最后一招'"), scene.indexOf('control('))
    await sceneFromPage({ project, base: 1, code: secondOnly })
    const add = await sceneFromAgent({ project, revision: 2, action: 'write', code: scene })
    assert.deepEqual(add.changed, ['s0'])
    const remove = await sceneFromAgent({ project, revision: 3, action: 'write', code: secondOnly })
    assert.deepEqual(remove.changed, ['s0'])
    const status = await studioStatus(project)
    assert.deepEqual(
      status.targets.map((t) => t.clip),
      ['s0']
    )
  }))
