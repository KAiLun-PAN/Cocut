import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { detect, installAgents, mergeJson, report, serverSpec, stableNode } from '../agents.js'

const read = async (file) => JSON.parse(await readFile(file, 'utf8'))
async function fixture(t, { clis = [] } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'cocut-agents-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const bin = join(home, 'bin')
  await mkdir(bin)
  for (const name of clis) await writeFile(join(bin, name), '')
  const calls = []
  const ctx = {
    home,
    env: { PATH: bin },
    apps: join(home, 'Applications'),
    dir: join(home, '.cocut', 'lab-desktop'),
    source: join(import.meta.dirname, '../..'),
    node: "/opt/it's node/bin/node",
    launcher: join(home, '.cocut', 'lab-desktop', 'launcher.mjs'),
    stateHome: join(home, 'state'),
    version: '1.2.3',
    run(file, args) {
      calls.push([file.split('/').pop(), ...args])
      return ctx.reply?.(file, args) ?? ''
    },
  }
  ctx.spec = serverSpec(ctx)
  return { home, ctx, calls }
}

test('没有任何 Agent 时不报错，给出可粘贴的通用配置', async (t) => {
  const { ctx } = await fixture(t)
  const rows = await installAgents(ctx)
  assert.ok(rows.every((r) => r.status === 'absent'))
  const text = report(rows, ctx.spec)
  assert.match(text, /未检测到/)
  assert.deepEqual(JSON.parse(text.slice(text.indexOf('{'))).mcpServers['cocut-lab'], {
    command: ctx.node,
    args: [ctx.launcher, '--app'],
  })
  await assert.rejects(installAgents(ctx, { only: ['nope'] }), /不认识/)
  const [named] = (await installAgents(ctx, { only: ['cursor'] })).filter((r) => r.id === 'cursor')
  assert.equal(named.status, 'failed')
  assert.match(report(await installAgents(ctx, { only: ['cursor'] })), /– Codex：本次未选择/)
})

test('Cursor、WorkBuddy、Antigravity、Qwen 只改自己的一项，保留其余配置并可撤销', async (t) => {
  const { home, ctx } = await fixture(t)
  const files = {
    cursor: join(home, '.cursor', 'mcp.json'),
    workbuddy: join(home, '.workbuddy', 'mcp.json'),
    antigravity: join(home, '.gemini', 'config', 'mcp_config.json'),
    qwen: join(home, '.qwen', 'settings.json'),
  }
  for (const file of Object.values(files)) await mkdir(join(file, '..'), { recursive: true })
  const mine = { mcpServers: { other: { command: 'x', args: [] } }, keep: 1 }
  await writeFile(files.cursor, JSON.stringify(mine), { mode: 0o640 })
  // Antigravity creates an empty file on first run.
  await writeFile(files.antigravity, '')
  const theirs = { hooks: [{ type: 'command', command: 'echo mine' }] }
  await writeFile(files.qwen, JSON.stringify({ theme: 'dark', hooks: { UserPromptSubmit: [theirs] } }))
  const rows = await installAgents(ctx)
  assert.deepEqual(
    rows.filter((r) => r.status === 'ready').map((r) => r.id),
    ['cursor', 'antigravity', 'qwen', 'workbuddy']
  )
  const cursor = await read(files.cursor)
  assert.deepEqual(cursor, { ...mine, mcpServers: { ...mine.mcpServers, 'cocut-lab': ctx.spec } })
  assert.equal((await stat(files.cursor)).mode & 0o777, 0o640)
  assert.deepEqual(await read(files.cursor + '.cocut-backup'), mine)
  assert.deepEqual((await read(files.workbuddy)).mcpServers['cocut-lab'], ctx.spec)
  assert.deepEqual((await read(files.antigravity)).mcpServers['cocut-lab'], ctx.spec)
  const hook = (await read(join(home, '.gemini', 'config', 'hooks.json')))['cocut-reference']
    .PreInvocation[0]
  assert.match(
    hook.command,
    /^'\/opt\/it'\\''s node\/bin\/node' '.*reference\.cjs' --home '.*' --agent 'Antigravity'$/
  )
  assert.ok((await readFile(join(ctx.dir, 'hooks', 'reference.cjs'), 'utf8')).includes('additionalContext'))
  const qwen = await read(files.qwen)
  assert.equal(qwen.theme, 'dark')
  assert.deepEqual(qwen.hooks.UserPromptSubmit[0], theirs)
  assert.match(qwen.hooks.UserPromptSubmit[1].hooks[0].command, /--agent 'Qwen Code'$/)
  // A second run changes nothing and adds no duplicate hook.
  const before = await readFile(files.qwen, 'utf8')
  await installAgents(ctx)
  assert.equal(await readFile(files.qwen, 'utf8'), before)
  await installAgents(ctx, { remove: true })
  assert.deepEqual(await read(files.cursor), mine)
  assert.deepEqual(await read(files.qwen), {
    theme: 'dark',
    hooks: { UserPromptSubmit: [theirs] },
    mcpServers: {},
  })
  assert.equal((await read(join(home, '.gemini', 'config', 'hooks.json')))['cocut-reference'], undefined)
})

test('读不懂的配置保持原样，一家失败不影响其他家', async (t) => {
  const { home, ctx } = await fixture(t)
  await mkdir(join(home, '.cursor'))
  await mkdir(join(home, '.workbuddy'))
  const broken = '{ "mcpServers": { // my note\n'
  await writeFile(join(home, '.cursor', 'mcp.json'), broken)
  const rows = await installAgents(ctx)
  const by = Object.fromEntries(rows.map((r) => [r.id, r]))
  assert.equal(by.cursor.status, 'failed')
  assert.match(by.cursor.detail, /保持原样/)
  assert.equal(await readFile(join(home, '.cursor', 'mcp.json'), 'utf8'), broken)
  assert.equal(by.workbuddy.status, 'ready')
  await writeFile(join(home, 'list.json'), '[]')
  await assert.rejects(
    mergeJson(join(home, 'list.json'), () => {}),
    /不是对象/
  )
  await writeFile(join(home, 'odd.json'), '{"mcpServers":[]}')
  const odd = { ...ctx, home: join(home, 'odd') }
  await mkdir(join(odd.home, '.workbuddy'), { recursive: true })
  await writeFile(join(odd.home, '.workbuddy', 'mcp.json'), '{"mcpServers":[]}')
  const [row] = (await installAgents(odd, { only: ['workbuddy'] })).filter((r) => r.id === 'workbuddy')
  assert.match(row.detail, /mcpServers 不是对象/)
})

test('Claude Code 生成可校验的插件并按顺序注册，重复安装走更新', async (t) => {
  const { ctx, calls } = await fixture(t, { clis: ['claude'] })
  const [row] = (await installAgents(ctx)).filter((r) => r.id === 'claude')
  assert.equal(row.status, 'ready')
  const root = join(ctx.dir, 'claude')
  const plugin = join(root, 'plugins', 'cocut')
  assert.deepEqual(calls, [
    ['claude', 'plugin', 'validate', plugin],
    ['claude', 'plugin', 'marketplace', 'add', root],
    ['claude', 'plugin', 'uninstall', 'cocut@cocut-lab-local'],
    ['claude', 'plugin', 'install', 'cocut@cocut-lab-local', '--scope', 'user'],
  ])
  const manifest = await read(join(plugin, '.claude-plugin', 'plugin.json'))
  assert.deepEqual([manifest.name, manifest.version], ['cocut', '1.2.3'])
  assert.deepEqual(manifest.mcpServers['cocut-lab'], ctx.spec)
  const market = await read(join(root, '.claude-plugin', 'marketplace.json'))
  assert.deepEqual(market.plugins[0], {
    name: 'cocut',
    source: './plugins/cocut',
    description: 'CoCut video editor',
  })
  const { hooks } = await read(join(plugin, 'hooks', 'hooks.json'))
  assert.match(
    hooks.UserPromptSubmit[0].hooks[0].command,
    /"\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/reference\.cjs" --home '.*' --agent 'Claude Code'$/
  )
  assert.ok((await readFile(join(plugin, 'skills', 'cocut-video-result', 'SKILL.md'), 'utf8')).length > 100)
  calls.length = 0
  ctx.reply = (_file, args) => {
    if (args[1] === 'marketplace' && args[2] === 'add') throw Error('Marketplace already exists')
  }
  assert.equal(
    (await installAgents(ctx, { only: ['claude'] })).find((r) => r.id === 'claude').status,
    'ready'
  )
  assert.deepEqual(
    calls.map((c) => c.slice(1, 4).join(' ')),
    [
      'plugin validate ' + plugin,
      'plugin marketplace add',
      'plugin marketplace update',
      'plugin uninstall cocut@cocut-lab-local',
      'plugin install cocut@cocut-lab-local',
    ]
  )
  ctx.reply = (_file, args) => {
    if (args[1] === 'validate') throw Error('plugin.json: unknown field')
  }
  const failed = (await installAgents(ctx, { only: ['claude'] })).find((r) => r.id === 'claude')
  assert.deepEqual([failed.status, failed.detail], ['failed', 'plugin.json: unknown field'])
})

test('豆包只给出界面里要填的三项，不写任何文件；OpenClaw 用它自己的命令注册', async (t) => {
  const { home, ctx, calls } = await fixture(t, { clis: ['openclaw'] })
  await mkdir(join(home, 'Applications', 'Doubao.app'), { recursive: true })
  const found = detect(ctx)
    .filter((a) => a.found)
    .map((a) => a.id)
  assert.deepEqual(found, process.platform === 'darwin' ? ['openclaw', 'doubao'] : ['openclaw'])
  ctx.reply = (_file, args) => {
    if (args[1] === 'show') throw Error('not found')
  }
  const rows = await installAgents(ctx, { only: ['openclaw', 'doubao'] })
  assert.deepEqual(calls.at(-1), [
    'openclaw',
    'mcp',
    'add',
    'cocut-lab',
    '--command',
    ctx.node,
    '--arg=' + ctx.launcher,
    '--arg=--app',
  ])
  ctx.reply = () => {
    throw Error("error: unknown command 'mcp'")
  }
  const [old] = await installAgents(ctx, { only: ['openclaw'] }).then((r) =>
    r.filter((x) => x.id === 'openclaw')
  )
  assert.deepEqual([old.status, /没有 mcp 命令/.test(old.detail)], ['failed', true])
  const [moved] = await installAgents({ ...ctx, needsEnv: true }, { only: ['openclaw'] }).then((r) =>
    r.filter((x) => x.id === 'openclaw')
  )
  assert.match(moved.detail, /手动添加/)
  if (process.platform === 'darwin') {
    const doubao = rows.find((r) => r.id === 'doubao')
    assert.equal(doubao.status, 'manual')
    assert.match(doubao.detail, /STDIO/)
    assert.ok(doubao.detail.includes(ctx.launcher))
    assert.match(report(rows), /→ 豆包/)
  }
})

test('在某个应用自带的 Node 上运行时，其他 Agent 用独立安装的 Node', async (t) => {
  const { home, ctx } = await fixture(t)
  const own = join(
    home,
    'Library',
    'Application Support',
    'Doubao',
    'sandbox_runtime',
    'bases',
    'x',
    'bin',
    'node'
  )
  const good = join(home, 'bin', 'node')
  const old = join(home, 'old', 'node')
  await writeFile(good, '')
  await mkdir(join(home, 'old'))
  await writeFile(old, '')
  const version = (file) => (file === old ? '20.11.0' : '22.14.0')
  // A normal Node is kept as it is, without looking anywhere else.
  assert.deepEqual(stableNode('/usr/local/bin/node', { home, env: ctx.env, version }), {
    node: '/usr/local/bin/node',
    shared: true,
  })
  // The one an earlier install recorded wins when it still works.
  assert.equal(stableNode(own, { home, env: { PATH: '' }, previous: good, version }).node, good)
  // Too old, missing or itself private: skip to the PATH.
  assert.equal(stableNode(own, { home, env: ctx.env, previous: old, version }).node, good)
  assert.equal(stableNode(own, { home, env: ctx.env, previous: own, version }).node, good)
  // Nothing else on the machine: it still works today, and says so.
  assert.deepEqual(stableNode(own, { home, env: { PATH: join(home, 'none') }, version: () => '' }), {
    node: own,
    shared: false,
  })
})
