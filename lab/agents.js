// One local stdio server for every agent. Each host keeps its own way of
// registering it, so nothing here guesses at a host that was not detected and
// nothing replaces a setting CoCut did not write.
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { chmod, copyFile, lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import assert from 'node:assert/strict'

export const server = 'cocut-lab'
const market = 'cocut-lab-local'
const quote = (value) => "'" + String(value).replaceAll("'", "'\\''") + "'"

export function serverSpec({ node, launcher, state }) {
  return { command: node, args: [launcher, '--app'], ...(state ? { env: { COCUT_LAB_HOME: state } } : {}) }
}

// An app's private runtime goes away when that app updates or is removed.
// Other agents must never start CoCut through it.
const privateRuntime = (file) =>
  /\/Library\/Application Support\/|\.app\/Contents\/|\/sandbox[_-]?runtime\//i.test(file)
const enough = (version) => {
  const [major, minor] = String(version).trim().replace(/^v/, '').split('.').map(Number)
  return major > 22 || (major === 22 && minor >= 14)
}
function nodeVersion(file) {
  try {
    return execFileSync(file, ['-p', 'process.versions.node'], { encoding: 'utf8', timeout: 5000 })
  } catch {
    return ''
  }
}
// Keep the Node this installer runs on unless it belongs to an app. Then
// prefer the one an earlier install recorded, the user's PATH and the usual
// places. With none of those the private one still works today.
export function stableNode(
  current,
  { home = homedir(), env = process.env, previous, version = nodeVersion } = {}
) {
  if (!privateRuntime(current)) return { node: current, shared: true }
  const nvm = join(home, '.nvm', 'versions', 'node')
  const managed = existsSync(nvm)
    ? readdirSync(nvm)
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
        .map((name) => join(nvm, name, 'bin', 'node'))
    : []
  const candidates = [
    previous,
    which('node', env),
    '/opt/homebrew/bin/node',
    '/usr/local/bin/node',
    join(home, '.volta', 'bin', 'node'),
    join(home, '.local', 'bin', 'node'),
    ...managed,
  ]
  for (const file of candidates)
    if (file && !privateRuntime(file) && existsSync(file) && enough(version(file)))
      return { node: file, shared: true }
  return { node: current, shared: false }
}

function which(name, env) {
  for (const dir of (env.PATH || '').split(delimiter)) {
    if (!dir) continue
    const file = join(dir, name)
    if (existsSync(file)) return file
  }
}
// Desktop apps ship a CLI outside PATH. Prefer the one the user put on PATH.
function bundled(home, id, apps) {
  if (process.platform !== 'darwin') return
  if (id === 'codex') {
    const file = join(apps, 'ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex')
    return existsSync(file) ? file : undefined
  }
  const root = join(home, 'Library', 'Application Support', 'Claude', 'claude-code')
  const number = (v) => v.split('.').map(Number)
  const newest = (a, b) => {
    const [x, y] = [number(a), number(b)]
    for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0)
    return 0
  }
  try {
    for (const version of readdirSync(root)
      .filter((v) => /^\d+\.\d+\.\d+$/.test(v))
      .sort(newest))
      for (const build of readdirSync(join(root, version))) {
        const file = join(root, version, build, 'claude.app', 'Contents', 'MacOS', 'claude')
        if (existsSync(file)) return file
      }
  } catch {}
}

export function detect({ home = homedir(), env = process.env, apps = '/Applications' } = {}) {
  const app = (name) => process.platform === 'darwin' && existsSync(join(apps, name + '.app'))
  const cli = (id) => which(id, env) || bundled(home, id, apps)
  return [
    { id: 'codex', name: 'Codex', cli: cli('codex'), attach: true },
    {
      id: 'claude',
      name: 'Claude Code',
      cli: cli('claude'),
      attach: true,
    },
    {
      id: 'cursor',
      name: 'Cursor',
      found: existsSync(join(home, '.cursor')) || app('Cursor'),
      attach: false,
    },
    {
      id: 'antigravity',
      name: 'Antigravity',
      found: existsSync(join(home, '.gemini', 'config')) || app('Antigravity') || !!which('agy', env),
      attach: true,
    },
    { id: 'openclaw', name: 'OpenClaw', cli: which('openclaw', env), attach: false },
    {
      id: 'qwen',
      name: 'Qwen Code',
      found: existsSync(join(home, '.qwen')) || !!which('qwen', env),
      attach: true,
    },
    {
      id: 'workbuddy',
      name: 'WorkBuddy',
      found: existsSync(join(home, '.workbuddy')) || app('WorkBuddy'),
      attach: false,
    },
    // Doubao adds local connectors in its own settings page. Nothing to write.
    { id: 'doubao', name: '豆包', found: app('Doubao') || app('豆包'), attach: false, manual: true },
  ].map((a) => ({ ...a, found: a.found ?? !!a.cli }))
}

// Another tool owns the rest of the file. Change one key, keep a first backup
// and refuse anything that is not a plain JSON object.
export async function mergeJson(file, change) {
  let text = ''
  let target = file
  try {
    target = await realpath(file)
    text = await readFile(target, 'utf8')
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
  let data
  try {
    data = text.trim() ? JSON.parse(text) : {}
  } catch {
    throw Error('配置文件不是有效的 JSON，已保持原样：' + file)
  }
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw Error('配置文件格式不是对象，已保持原样：' + file)
  const before = JSON.stringify(data)
  change(data)
  if (JSON.stringify(data) === before) return false
  await mkdir(dirname(target), { recursive: true })
  if (text && !existsSync(target + '.cocut-backup')) await copyFile(target, target + '.cocut-backup')
  const mode = text ? (await lstat(target)).mode & 0o777 : 0o600
  const tmp = target + '.' + randomUUID()
  await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', { mode, flag: 'wx' })
  if ((await readFile(target, 'utf8').catch(() => '')) !== text) {
    await rm(tmp, { force: true })
    throw Error('配置文件在安装过程中被修改，请重试：' + file)
  }
  await rename(tmp, target)
  return true
}
const group = (data, key) => {
  if (data[key] === undefined) data[key] = {}
  if (!data[key] || typeof data[key] !== 'object' || Array.isArray(data[key]))
    throw Error('配置里的 ' + key + ' 不是对象，已保持原样')
  return data[key]
}
const setServer = (file, spec) =>
  mergeJson(file, (data) => {
    const servers = group(data, 'mcpServers')
    if (spec) servers[server] = spec
    else delete servers[server]
  })

const save = (folder, file, value) =>
  writeFile(join(folder, file), JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
const hookCommand = (ctx, script, agent) =>
  quote(ctx.node) + ' ' + script + ' --home ' + quote(ctx.stateHome) + ' --agent ' + quote(agent)

async function sharedHook(ctx, agent) {
  await mkdir(join(ctx.dir, 'hooks'), { recursive: true })
  const script = join(ctx.dir, 'hooks', 'reference.cjs')
  await copyFile(join(ctx.source, 'lab', 'hooks', 'reference.cjs'), script)
  return { type: 'command', command: hookCommand(ctx, quote(script), agent.name), timeout: 5 }
}
const ours = (row) =>
  row?.hooks?.some?.((h) => /reference\.cjs/.test(h?.command) && /--agent/.test(h.command))

const hosts = {
  // Codex keeps a plugin: MCP, the delivery skill and three reviewed hooks.
  async codex(ctx, agent) {
    const { dir, source, node, launcher, state } = ctx
    const name = server
    const id = name + '@' + market
    const plugin = join(dir, 'plugins', name)
    const catalog = join(dir, '.agents', 'plugins')
    const cli = (...args) => JSON.parse(ctx.run(agent.cli, ['plugin', ...args, '--json']))
    const existing = cli('marketplace', 'list').marketplaces.find((m) => m.name === market)
    if (existing && resolve(existing.root) !== dir) throw Error('CoCut 市场目录已被占用')
    const version = '0.9.10'
    const skill = 'cocut-video-result'
    const skills = join(plugin, 'skills', skill)
    const hooks = join(plugin, 'hooks')
    for (const d of [plugin, catalog, skills, hooks]) await mkdir(d, { recursive: true })
    await copyFile(join(source, 'skills', skill, 'SKILL.md'), join(skills, 'SKILL.md'))
    for (const file of ['video-result.cjs', 'reference.cjs'])
      await copyFile(join(source, 'lab', 'hooks', file), join(hooks, file))
    const result = {
      type: 'command',
      command: quote(node) + ' "$PLUGIN_ROOT/hooks/video-result.cjs"',
      timeout: 5,
    }
    const reference = {
      type: 'command',
      command: hookCommand(ctx, '"$PLUGIN_ROOT/hooks/reference.cjs"', agent.name),
      timeout: 5,
    }
    await save(hooks, 'hooks.json', {
      hooks: {
        SessionStart: [{ hooks: [result] }],
        Stop: [{ hooks: [result] }],
        UserPromptSubmit: [{ hooks: [reference] }],
      },
    })
    await save(catalog, 'marketplace.json', {
      name: market,
      interface: { displayName: 'CoCut' },
      plugins: [
        {
          name,
          source: { source: 'local', path: './plugins/' + name },
          policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
          category: 'Productivity',
        },
      ],
    })
    await copyFile(join(source, 'public', 'cocut.svg'), join(plugin, 'cocut.svg'))
    await writeFile(join(plugin, 'cocut-node'), '#!/bin/sh\nexec "$COCUT_NODE" "$@"\n')
    await chmod(join(plugin, 'cocut-node'), 0o700)
    await save(plugin, 'plugin.json', {
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      name,
      version,
      skills: './skills/',
      description: 'Use CoCut for local video edits, frame references and editable video deliveries.',
      extensions: {
        'com.openai': {
          hooks: './hooks/hooks.json',
          interface: {
            displayName: 'CoCut',
            developerName: 'CoCut',
            shortDescription: '剪辑本地视频，框选画面发到对话，交付成片时附上剪辑入口',
            category: 'Productivity',
            capabilities: ['Read', 'Write'],
            composerIcon: './cocut.svg',
            logo: './cocut.svg',
            defaultPrompt: ['打开 CoCut', '读取 CoCut 选区'],
          },
        },
      },
    })
    const config = {
      $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      mcpServers: {
        [name]: {
          type: 'stdio',
          command: './cocut-node',
          env: { COCUT_NODE: node, ...(state ? { COCUT_LAB_HOME: state } : {}) },
          args: [launcher, '--app'],
        },
      },
    }
    await save(plugin, 'mcp.json', config)
    if (!existing) cli('marketplace', 'add', dir)
    const installed = cli('add', id)
    assert.equal(installed.pluginId, id)
    assert.deepEqual(JSON.parse(await readFile(join(installed.installedPath, 'mcp.json'), 'utf8')), config)
    const found = cli('list', '--marketplace', market).installed.find((item) => item.pluginId === id)
    assert(found?.enabled && found.version === version, '插件未更新至 ' + version)
    return '插件 ' + found.version + ' 已启用。请在 设置 → Hooks 审阅 CoCut 的三个 Hooks，然后重启桌面端'
  },

  // Claude Code loads the same server, skill and prompt hook from a plugin.
  async claude(ctx, agent) {
    const root = join(ctx.dir, 'claude')
    const plugin = join(root, 'plugins', 'cocut')
    const skill = 'cocut-video-result'
    for (const d of ['.claude-plugin', 'hooks', join('skills', skill)])
      await mkdir(join(plugin, d), { recursive: true })
    await mkdir(join(root, '.claude-plugin'), { recursive: true })
    await copyFile(join(ctx.source, 'skills', skill, 'SKILL.md'), join(plugin, 'skills', skill, 'SKILL.md'))
    await copyFile(
      join(ctx.source, 'lab', 'hooks', 'reference.cjs'),
      join(plugin, 'hooks', 'reference.cjs')
    )
    await save(join(plugin, '.claude-plugin'), 'plugin.json', {
      name: 'cocut',
      version: ctx.version,
      description:
        'Edit local videos in CoCut. Picked clips, frames and regions travel with your next message.',
      author: { name: 'CoCut' },
      license: 'MIT',
      mcpServers: { [server]: ctx.spec },
    })
    await save(join(plugin, 'hooks'), 'hooks.json', {
      hooks: {
        UserPromptSubmit: [
          {
            hooks: [
              {
                type: 'command',
                command: hookCommand(ctx, '"${CLAUDE_PLUGIN_ROOT}/hooks/reference.cjs"', agent.name),
                timeout: 5,
              },
            ],
          },
        ],
      },
    })
    await save(join(root, '.claude-plugin'), 'marketplace.json', {
      name: market,
      description: 'CoCut, a local video editor for agents',
      owner: { name: 'CoCut' },
      plugins: [{ name: 'cocut', source: './plugins/cocut', description: 'CoCut video editor' }],
    })
    const cli = (...args) => ctx.run(agent.cli, ['plugin', ...args])
    cli('validate', plugin)
    try {
      cli('marketplace', 'add', root)
    } catch (e) {
      // A second run finds the marketplace in place. Refresh its listing.
      if (!/already|exist|已/i.test(e.message)) throw e
      cli('marketplace', 'update', market)
    }
    // The cached copy is keyed by version and a repeated install keeps it.
    // Remove it first so a changed skill or hook takes effect.
    try {
      cli('uninstall', 'cocut@' + market)
    } catch {}
    cli('install', 'cocut@' + market, '--scope', 'user')
    return '插件已安装。新开一个会话后生效，选中的内容会随下一条消息带入'
  },

  async cursor(ctx) {
    const file = join(ctx.home, '.cursor', 'mcp.json')
    const changed = await setServer(file, ctx.spec)
    return (changed ? '已写入 ' : '已是最新 ') + file + '。在 Cursor 设置的 MCP 页启用 cocut-lab'
  },

  async antigravity(ctx, agent) {
    const folder = join(ctx.home, '.gemini', 'config')
    const hook = await sharedHook(ctx, agent)
    const changed = await setServer(join(folder, 'mcp_config.json'), ctx.spec)
    await mergeJson(join(folder, 'hooks.json'), (data) => {
      data['cocut-reference'] = { PreInvocation: [hook] }
    })
    return (changed ? '已写入 ' : '已是最新 ') + join(folder, 'mcp_config.json') + ' 和提交钩子'
  },

  // Qwen Code keeps servers and hooks in one settings file.
  async qwen(ctx, agent) {
    const file = join(ctx.home, '.qwen', 'settings.json')
    const hook = await sharedHook(ctx, agent)
    const changed = await mergeJson(file, (data) => {
      group(data, 'mcpServers')[server] = ctx.spec
      const hooks = group(data, 'hooks')
      const rows = hooks.UserPromptSubmit ?? []
      if (!Array.isArray(rows)) throw Error('配置里的 hooks.UserPromptSubmit 不是列表，已保持原样')
      hooks.UserPromptSubmit = [...rows.filter((r) => !ours(r)), { hooks: [hook] }]
    })
    return (changed ? '已写入 ' : '已是最新 ') + file + '，选中的内容会随下一条消息带入'
  },

  async workbuddy(ctx) {
    const file = join(ctx.home, '.workbuddy', 'mcp.json')
    const changed = await setServer(file, ctx.spec)
    return (changed ? '已写入 ' : '已是最新 ') + file + '。回到 WorkBuddy 确认信任 cocut-lab 后生效'
  },

  async doubao(ctx) {
    const { command, args, env } = ctx.spec
    return (
      '需要在豆包里添加一次：插件 · 技能 → 右上角「添加」→ 新建自定义连接器。服务器名称填 CoCut，传输类型选 STDIO，命令填 ' +
      command +
      '，参数逐行添加 ' +
      args.join(' 和 ') +
      (env ? '，环境变量添加 COCUT_LAB_HOME，值填 ' + env.COCUT_LAB_HOME : '') +
      '，然后保存。之后在豆包里说“打开 CoCut”，选中片段后直接说怎么改'
    )
  },

  async openclaw(ctx, agent) {
    // Its mcp add takes no environment. Only the default state can be reached.
    if (ctx.needsEnv) throw Error('状态目录不是默认位置，请手动添加下面的通用配置')
    try {
      ctx.run(agent.cli, ['mcp', 'show', server, '--json'])
      return '已注册'
    } catch (e) {
      if (/unknown command/i.test(e.message))
        throw Error('这个版本的 OpenClaw 没有 mcp 命令。升级 OpenClaw 后重新运行，或手动添加下面的通用配置')
    }
    const { command, args } = ctx.spec
    ctx.run(agent.cli, ['mcp', 'add', server, '--command', command, ...args.map((a) => '--arg=' + a)])
    return '已通过 openclaw mcp add 注册'
  },
}

const removers = {
  async codex(ctx, agent) {
    ctx.run(agent.cli, ['plugin', 'remove', server + '@' + market])
  },
  async claude(ctx, agent) {
    ctx.run(agent.cli, ['plugin', 'uninstall', 'cocut@' + market])
    ctx.run(agent.cli, ['plugin', 'marketplace', 'remove', market])
  },
  cursor: (ctx) => setServer(join(ctx.home, '.cursor', 'mcp.json')),
  async antigravity(ctx) {
    const folder = join(ctx.home, '.gemini', 'config')
    await setServer(join(folder, 'mcp_config.json'))
    await mergeJson(join(folder, 'hooks.json'), (data) => delete data['cocut-reference'])
  },
  async openclaw(ctx, agent) {
    ctx.run(agent.cli, ['mcp', 'unset', server])
  },
  qwen: (ctx) =>
    mergeJson(join(ctx.home, '.qwen', 'settings.json'), (data) => {
      delete group(data, 'mcpServers')[server]
      const hooks = group(data, 'hooks')
      if (!Array.isArray(hooks.UserPromptSubmit)) return
      hooks.UserPromptSubmit = hooks.UserPromptSubmit.filter((r) => !ours(r))
      if (!hooks.UserPromptSubmit.length) delete hooks.UserPromptSubmit
    }),
  workbuddy: (ctx) => setServer(join(ctx.home, '.workbuddy', 'mcp.json')),
  doubao: async () => '请在豆包的 插件 · 技能 → 管理 里删除 CoCut 连接器',
}

export function runner(env = process.env) {
  return (file, args) => {
    try {
      return execFileSync(file, args, {
        encoding: 'utf8',
        timeout: 90000,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (e) {
      const detail = String(e.stderr || e.stdout || e.message)
        .trim()
        .split('\n')
        .slice(-3)
        .join(' ')
      throw Error(detail.slice(0, 400) || '命令没有完成')
    }
  }
}

// Register with every detected agent, or only the ones named. One failing
// host never blocks the others, and never leaves a stack trace as the answer.
export async function installAgents(ctx, { only, remove = false } = {}) {
  const agents = detect(ctx)
  const unknown = (only || []).filter((id) => !agents.some((a) => a.id === id))
  if (unknown.length)
    throw Error('不认识的 Agent：' + unknown.join('、') + '。可选 ' + agents.map((a) => a.id).join('、'))
  const rows = []
  for (const agent of agents) {
    if (only ? !only.includes(agent.id) : !agent.found) {
      rows.push({ ...agent, status: only ? 'skipped' : 'absent' })
      continue
    }
    if (!agent.found) {
      rows.push({
        ...agent,
        status: 'failed',
        detail: '没有找到 ' + agent.name + '，请先安装或把它的命令加入 PATH',
      })
      continue
    }
    try {
      const detail = await (remove ? removers : hosts)[agent.id](ctx, agent)
      const status = agent.manual ? 'manual' : remove ? 'removed' : 'ready'
      rows.push({ ...agent, status, detail: remove && !agent.manual ? '已移除' : detail })
    } catch (e) {
      rows.push({ ...agent, status: 'failed', detail: e.message })
    }
  }
  return rows
}

export function report(rows, spec) {
  const mark = { ready: '✓', removed: '✓', manual: '→', failed: '✗', absent: '–', skipped: '–' }
  const lines = rows.map(
    (r) =>
      mark[r.status] +
      ' ' +
      r.name +
      '：' +
      (r.status === 'absent' ? '未检测到，已跳过' : r.status === 'skipped' ? '本次未选择' : r.detail)
  )
  if (spec)
    lines.push(
      '',
      '其他支持本机 MCP 的 Agent：把下面这段合并进它的 MCP 配置，保留已有的其他服务。',
      JSON.stringify({ mcpServers: { [server]: spec } }, null, 2)
    )
  return lines.join('\n')
}
