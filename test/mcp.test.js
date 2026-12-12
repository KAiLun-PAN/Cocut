import test from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { mkdtemp, copyFile, writeFile, rm, symlink, stat, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
test(
  'real MCP stdio session: analyze, propose simultaneously, resolve conflicts, publish',
  { timeout: 45000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'swarm mcp-'))
    const client = new Client({ name: 'test', version: '1.0.0' })
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [resolve('bin/cocut.js'), 'mcp', '--root', dir],
    })
    t.after(async () => {
      await client.close()
      await rm(dir, { force: true, recursive: true })
    })
    await client.connect(transport)
    const raw = (name, args) => client.callTool({ name, arguments: args })
    async function call(name, args) {
      const response = await raw(name, args)
      assert.ok(!response.isError, response.content[0].text)
      return JSON.parse(response.content[0].text)
    }
    const tools = await client.listTools()
    assert.ok(tools.tools.some((t) => t.name === 'swarm_propose'))
    const outside = resolve('examples/first-light.mp4')
    assert.ok((await raw('swarm_open', { file: outside })).isError)
    if (process.platform !== 'win32') {
      await symlink(outside, join(dir, 'link.mp4'))
      assert.ok((await raw('swarm_open', { file: 'link.mp4' })).isError)
    }
    const { project, studio } = await call('swarm_open', { demo: true })
    const initial = await call('swarm_status', { project, wait: true })
    assert.equal(initial.status, 'review')
    assert.equal(initial.version, 0)
    const preview = await raw('swarm_frame', { project, index: 1 })
    assert.ok(preview.content[1].data.length > 1000)
    await Promise.all([
      copyFile(resolve('examples/dawn.mp4'), join(dir, 'title.mp4')),
      copyFile(resolve('scripts/narration.flac'), join(dir, 'sound.flac')),
      writeFile(join(dir, 'title.js'), '// text only'),
    ])
    const begin = await call('swarm_asset', { project, action: 'begin', code: 'title.js', name: 'Opening' })
    await call('swarm_asset', {
      project,
      action: 'progress',
      asset: begin.id,
      generation: begin.generation,
      progress: 50,
    })
    const [video, audio] = await Promise.all([
      call('swarm_asset', {
        project,
        action: 'finish',
        asset: begin.id,
        generation: begin.generation,
        file: 'title.mp4',
        watch: false,
      }),
      call('swarm_asset', { project, action: 'add', file: 'sound.flac', watch: false }),
    ])
    const poster = await raw('swarm_poster', { project, asset: video.id })
    assert.equal(poster.content[0].type, 'image')
    const selected = await fetch(new URL('selection?id=' + project, studio), {
      method: 'POST',
      headers: { 'X-Cocut': '1' },
      body: JSON.stringify({ asset: video.id }),
    })
    assert.ok(selected.ok)
    const selection = await call('swarm_selection', { project })
    assert.equal(selection.selected.item.codeName, 'title.js')
    assert.ok(
      (await raw('swarm_asset', { project, action: 'progress', asset: video.id, progress: 50 })).isError
    )
    const send = (patch) => call('swarm_propose', { project, baseVersion: 0, patch })
    const result = await Promise.all([
      send({ role: 'story', drop: [2] }),
      send({ role: 'graphics', art: [{ cue: 4, kind: 'label', title: '薄雾之后' }] }),
      send({ role: 'sound', pace: 'balanced' }),
      send({ role: 'captions', changes: [{ id: 1, text: '天亮之前，山是什么颜色？' }] }),
      send({ role: 'vision', protect: [{ start: 12, end: 13 }] }),
      send({
        role: 'picture',
        layers: [{ id: 'intro', asset: video.id, track: 'v2', from: 0, at: 2, frames: 72 }],
      }),
      send({
        role: 'music',
        layers: [{ id: 'sound', asset: audio.id, track: 'a3', from: 0, at: 50, frames: 48, gain: 0.16 }],
      }),
    ])
    assert.deepEqual(result.map((x) => x.revision).sort(), [1, 2, 3, 4, 5, 6, 7])
    assert.ok(
      (await raw('swarm_propose', { project, baseVersion: 0, patch: { role: 'story', drop: [] } })).isError
    )
    const info = await call('swarm_status', { project })
    assert.equal(info.revision, 7)
    const pending = await (await fetch(new URL('state?id=' + project, studio))).json()
    assert.equal(pending.revision, 7)
    assert.equal(pending.pending.length, 7)
    assert.equal(pending.draft.frames, 378)
    const stale = await fetch(new URL('render?id=' + project, studio), {
      method: 'POST',
      headers: { 'X-Cocut': '1' },
      body: JSON.stringify({ version: 0, revision: 2, options: {} }),
    })
    assert.equal(stale.status, 409)
    assert.equal(info.draft.segments, 5)
    assert.ok((await raw('swarm_render', { project, baseVersion: 0, revision: 3 })).isError)
    const render = await call('swarm_render', { project, baseVersion: 0, revision: 7 })
    assert.equal(render.status, 'working')
    const final = await call('swarm_status', { project, wait: true })
    assert.equal(final.status, 'ready', final.error)
    assert.equal(final.version, 1)
    assert.ok((await stat(final.output)).size > 10000)
    assert.ok(
      (await raw('swarm_propose', { project, baseVersion: 0, patch: { role: 'sound', pace: 'tight' } }))
        .isError
    )
    const state = await (await fetch(new URL('state?id=' + project, studio))).json()
    assert.equal(state.edit.frames, 378)
    assert.ok(state.edit.storyboard.scenes.some((s) => s.title === '薄雾之后'))
    assert.equal(state.edit.layers.length, 2)
    assert.deepEqual(
      state.edit.layers.map((l) => l.revision),
      [1, 1]
    )
    assert.ok(!JSON.stringify(state).includes(dir))
    assert.equal((await call('swarm_resume', { project })).version, 1)
    assert.equal(state.events.filter((e) => e.action === 'proposal').length, 7)
  }
)

test(
  'MCP assembles an editable reel, rejects outside files, and waits for review before export',
  { timeout: 65000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'cocut-reel-'))
    const client = new Client({ name: 'reel-test', version: '1.0.0' })
    t.after(async () => {
      await client.close()
      await rm(dir, { recursive: true, force: true, maxRetries: 5 })
    })
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve('bin/cocut.js'), 'mcp', '--root', dir],
      })
    )
    const call = async (name, args) => {
      const response = await client.callTool({ name, arguments: args })
      assert.ok(!response.isError, response.content[0].text)
      return JSON.parse(response.content[0].text)
    }
    const files = ['dawn.mp4', 'first-light.mp4']
    for (const file of files) await copyFile(resolve('examples', file), join(dir, file))
    await assert.rejects(
      call('swarm_montage', { files: [files[0], resolve('examples', files[1])] }),
      /outside|root|directory/i
    )
    const { project } = await call('swarm_montage', { files, target: 2, aspect: 'portrait', music: 'off' })
    const status = () => call('swarm_status', { project, wait: true })
    const review = await status()
    assert.equal(review.status, 'review', review.error)
    assert.equal(review.output, undefined)
    assert.equal(review.draft.frames, 60)
    assert.equal(review.meta.height, 1920)
    assert.equal(review.assets.length, 2)
    assert.deepEqual(
      review.reel.shots.map((s) => s.name),
      files
    )
    assert.equal(review.draft.options.primary.length, 2)
    const primary = [...review.draft.options.primary].reverse()
    await call('swarm_render', {
      project,
      baseVersion: 0,
      revision: review.revision,
      overrides: { primary },
    })
    const done = await status()
    assert.equal(done.status, 'ready', done.error)
    assert.equal(done.draft.spans[0].id, primary[0].id)
    assert.equal(done.version, 1)
    assert.ok((await stat(done.output)).size > 10000)
  }
)
