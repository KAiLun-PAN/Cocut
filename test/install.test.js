import test from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { mkdtemp, realpath, readdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { installMcp } from '../lib/install.js'
import { writeDesktopBundle, studioStatus, writeShortcut } from '../lib/desktop.js'

async function folder(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cocut media space ')))
  t.after(() => rm(root, { force: true, recursive: true }))
  return root
}

// Resolve the packaged command exactly as the plugin host would. In a
// desktop launch, PATH may contain no Node, npm or shell initialization.
async function desktopServer(t, root) {
  const dir = await folder(t)
  const bundle = await writeDesktopBundle(dir, root, false)
  const server = bundle.mcpServers['cocut-studio']
  if (process.platform !== 'win32') {
    assert.equal(server.command, './cocut-node')
    server.command = join(dir, 'plugins/cocut', server.command)
    server.env.PATH = '/usr/bin:/bin'
  }
  return server
}

test('the same scoped stdio server can be registered by different clients without using a shell', async (t) => {
  const root = await folder(t)
  const {
    mcpServers: { cocut },
  } = await installMcp('stdio', { root })
  assert.deepEqual(cocut.args.slice(1), ['mcp', '--root', root, '--share'])
  for (const host of ['codex', 'claude', 'openclaw']) {
    const plan = await installMcp(host, {
      root,
      dryRun: true,
      follow: host === 'openclaw' ? undefined : root,
    })
    assert.deepEqual(plan.command.slice(0, 3), [host, 'mcp', 'add'])
    assert.ok(plan.command.includes('cocut'))
    if (host === 'openclaw') assert.ok(plan.command.includes('--arg=' + root))
    else assert.deepEqual(plan.command.slice(-6), [cocut.command, ...cocut.args])
    if (host === 'claude') assert.ok(plan.command.includes('local'))
  }
  assert.deepEqual(await readdir(root), [])
  await assert.rejects(installMcp('bad', { root, dryRun: true }))
  await assert.rejects(installMcp('codex', { root: '', dryRun: true }))
  await assert.rejects(installMcp('openclaw', { root, follow: root, dryRun: true }))
  await assert.rejects(installMcp('codex', { root, follow: root, asr: true, dryRun: true }))
  const output = await installMcp('stdio', { root, connect: true })
  assert.equal(output.mcpServers.cocut.args.at(-1), '--connect')
})

test(
  'two cold MCP clients share a single studio without a daemon, project scan or model',
  { timeout: 45000 },
  async (t) => {
    const root = await folder(t)
    const {
      mcpServers: { cocut },
    } = await installMcp('stdio', { root })
    const clients = [1, 2].map((i) => new Client({ name: 'client-' + i, version: '1' }))
    try {
      const desktop = await desktopServer(t, root)
      await Promise.all([
        clients[0].connect(new StdioClientTransport(cocut)),
        clients[1].connect(new StdioClientTransport(desktop)),
      ])
      assert.ok((await studioStatus(root)).studio)
      assert.deepEqual(await readdir(join(root, '.cocut')), ['studio.json'])
      const list = await Promise.all(
        clients.map(async (c) => (await c.listTools()).tools.map((x) => x.name))
      )
      assert.deepEqual(list[0], list[1])
      assert.ok(list[0].includes('swarm_preview'))
      const open = await clients[0].callTool({
        name: 'swarm_open',
        arguments: { demo: true, multitrack: true },
      })
      assert.ok(!open.isError, open.content[0].text)
      const { project, studio } = JSON.parse(open.content[0].text)
      const frame = await clients[1].callTool({ name: 'swarm_panel', arguments: {} })
      assert.equal(frame.structuredContent.project, project)
      const shortcut = await writeShortcut(root, root, project)
      assert.equal(shortcut, join(root, 'Cocut-' + project.slice(0, 8) + '.cocut'))
      const view = await clients[1].callTool({ name: 'swarm_studio', arguments: { project } })
      assert.equal(view.structuredContent.project, project)
      assert.equal(view._meta['cocut/studio'], studio)
      const done = await clients[1].callTool({ name: 'swarm_status', arguments: { project, wait: true } })
      const status = JSON.parse(done.content[0].text)
      assert.equal(status.status, 'review')
      assert.equal(status.version, 0)
      assert.equal(status.output, undefined)
      const run = (...args) =>
        promisify(execFile)(cocut.command, [cocut.args[0], 'studio', ...args], { cwd: root, timeout: 8000 })
      const reused = await run('--root', '.', '--out', '.cocut')
      assert.ok(reused.stdout.includes(studio))
      await assert.rejects(run('--port', '12345'), /already running/)
      assert.equal(
        (await clients[0].callTool({ name: 'swarm_studio', arguments: {} })).structuredContent.project,
        project
      )
    } finally {
      await Promise.all(clients.map((c) => c.close()))
    }
    assert.equal((await studioStatus(root)).studio, false)
  }
)

test(
  'a saved shortcut survives a standalone plugin restart without a new sample or render',
  {
    timeout: 90000,
  },
  async (t) => {
    const root = await folder(t)
    const server = await desktopServer(t, root)
    async function session(run) {
      const client = new Client({ name: 'cocut-viewer-test', version: '1' })
      try {
        await client.connect(new StdioClientTransport(server))
        const call = async (name, args = {}) => {
          const result = await client.callTool({ name, arguments: args })
          assert.ok(!result.isError, result.content[0]?.text)
          return result
        }
        const ready = async (project) => {
          let state
          do {
            const response = await call('swarm_status', { project, wait: true })
            state = JSON.parse(response.content[0].text)
          } while (state.status === 'working')
          assert.equal(state.status, 'ready', state.error)
          assert.equal(state.version, 1)
          return state.output
        }
        await run(call, ready)
      } finally {
        await client.close()
      }
      assert.equal((await studioStatus(root)).studio, false)
    }
    let saved, output, modified
    await session(async (call, ready) => {
      const { project } = (await call('swarm_panel')).structuredContent
      output = await ready(project)
      modified = (await stat(output)).mtimeMs
      saved = await writeShortcut(root, root)
    })
    await session(async (call, ready) => {
      const file = { name: 'test.cocut', resourceUri: 'host-resource://viewer' }
      assert.equal((await call('swarm_project', { file }))._meta['cocut/resume'], true)
      const { project } = JSON.parse(await readFile(saved, 'utf8'))
      await call('swarm_resume', { project })
      assert.equal(await ready(project), output)
      assert.equal((await stat(output)).mtimeMs, modified)
      assert.equal((await call('swarm_panel')).structuredContent.project, project)
      assert.equal((await call('swarm_project', { file }))._meta['cocut/resume'], undefined)
      const directories = await readdir(join(root, '.cocut'), { withFileTypes: true })
      assert.deepEqual(
        directories.filter((f) => f.isDirectory()).map((f) => f.name),
        [project]
      )
    })
  }
)
