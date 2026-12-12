import test from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { mkdtemp, rm, symlink, stat, readFile } from 'node:fs/promises'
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
    const send = (patch) => call('swarm_propose', { project, baseVersion: 0, patch })
    const result = await Promise.all([
      send({ role: 'story', drop: [2] }),
      send({ role: 'sound', pace: 'balanced' }),
      send({ role: 'captions', changes: [{ id: 1, text: '天亮之前，山是什么颜色？' }] }),
      send({ role: 'vision', protect: [{ start: 12, end: 13 }] }),
    ])
    assert.deepEqual(result.map((x) => x.revision).sort(), [1, 2, 3, 4])
    assert.ok(
      (await raw('swarm_propose', { project, baseVersion: 0, patch: { role: 'story', drop: [] } })).isError
    )
    const info = await call('swarm_status', { project })
    assert.equal(info.revision, 4)
    const pending = await (await fetch(new URL('state?id=' + project, studio))).json()
    assert.equal(pending.revision, 4)
    assert.equal(pending.pending.length, 4)
    assert.equal(pending.draft.frames, 378)
    const stale = await fetch(new URL('render?id=' + project, studio), {
      method: 'POST',
      headers: { 'X-Cocut': '1' },
      body: JSON.stringify({ version: 0, revision: 2, options: {} }),
    })
    assert.equal(stale.status, 409)
    assert.equal(info.draft.segments, 5)
    assert.ok((await raw('swarm_render', { project, baseVersion: 0, revision: 3 })).isError)
    const render = await call('swarm_render', { project, baseVersion: 0, revision: 4 })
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
    assert.equal(state.events.filter((e) => e.action === 'proposal').length, 4)
  }
)
