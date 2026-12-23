import { activate } from './launcher.mjs'
import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile, copyFile, chmod, rename } from 'node:fs/promises'
import { join, resolve, isAbsolute, basename } from 'node:path'
import { homedir } from 'node:os'
import assert from 'node:assert/strict'
const name = 'cocut-lab',
  market = 'cocut-lab-local',
  id = name + '@' + market
const directory = join(homedir(), '.cocut', 'lab-desktop')
const plugin = join(directory, 'plugins', name)
const catalog = join(directory, '.agents', 'plugins')
const cli = (...args) =>
  JSON.parse(execFileSync('codex', ['plugin', ...args, '--json'], { encoding: 'utf8' }))
const existing = cli('marketplace', 'list').marketplaces.find((m) => m.name === market)
if (existing && resolve(existing.root) !== directory) throw Error('CoCut Lab 市场目录已被占用')
// Old development installs stored relative project bindings under their checkout.
// Preserve that directory (including selections and undo receipts) on migration.
const oldConfig = await readFile(join(plugin, 'mcp.json'), 'utf8').catch((e) => {
  if (e.code !== 'ENOENT') throw e
})
const old = oldConfig && JSON.parse(oldConfig).mcpServers?.[name]
function stateDirectory() {
  const custom = process.env.COCUT_LAB_HOME || old?.env?.COCUT_LAB_HOME
  if (custom) return resolve(custom)
  const script = old?.args?.[0]
  if (script && isAbsolute(script) && basename(script) === 'mcp.js') {
    const runs = resolve(script, '../../runs')
    if (existsSync(join(runs, 'studio-binding.json'))) return runs
  }
  if (old || basename(resolve(import.meta.dirname, '../..')) === '@kailun-pan')
    return join(directory, 'state')
  return resolve(import.meta.dirname, '../runs')
}
process.env.COCUT_LAB_HOME = stateDirectory()
const { setup } = await import('./setup.js')
const project = await setup(process.argv.slice(2))
console.log('CoCut Lab', project.created ? '已创建示例' : '已连接', project.project, 'v' + project.version)
for (const d of [plugin, catalog]) await mkdir(d, { recursive: true })
const version = '0.9.1'
const launcher = join(directory, 'launcher.mjs')
const skill = 'cocut-video-result'
const skills = join(plugin, 'skills', skill)
const hooks = join(plugin, 'hooks')
await mkdir(skills, { recursive: true })
await mkdir(hooks, { recursive: true })
await copyFile(join(import.meta.dirname, '../skills', skill, 'SKILL.md'), join(skills, 'SKILL.md'))
await copyFile(join(import.meta.dirname, 'hooks/video-result.cjs'), join(hooks, 'video-result.cjs'))
const save = (folder, file, obj) =>
  writeFile(join(folder, file), JSON.stringify(obj, null, 2) + '\n', { mode: 0o600 })
const node = "'" + process.execPath.replaceAll("'", "'\\''") + "'"
const hook = { type: 'command', command: node + ' "$PLUGIN_ROOT/hooks/video-result.cjs"', timeout: 5 }
await save(hooks, 'hooks.json', { hooks: { SessionStart: [{ hooks: [hook] }], Stop: [{ hooks: [hook] }] } })
await save(catalog, 'marketplace.json', {
  name: market,
  interface: { displayName: 'CoCut Lab' },
  plugins: [
    {
      name,
      source: { source: 'local', path: './plugins/' + name },
      policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
      category: 'Productivity',
    },
  ],
})
await copyFile(join(import.meta.dirname, '../public/cocut.svg'), join(plugin, 'cocut.svg'))
await writeFile(join(plugin, 'cocut-node'), '#!/bin/sh\nexec "$COCUT_NODE" "$@"\n')
await chmod(join(plugin, 'cocut-node'), 0o700)
await save(plugin, 'plugin.json', {
  $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
  name,
  version,
  skills: './skills/',
  description: 'Open CoCut Lab and attach a timecoded frame or timeline range to this conversation.',
  extensions: {
    'com.openai': {
      hooks: './hooks/hooks.json',
      interface: {
        displayName: 'CoCut Lab',
        developerName: 'CoCut',
        shortDescription: '从视频结果打开多轨剪辑台，框选画面引用到对话',
        category: 'Productivity',
        capabilities: ['Read', 'Write'],
        composerIcon: './cocut.svg',
        logo: './cocut.svg',
        defaultPrompt: ['打开 CoCut Lab 剪辑台', '读取 CoCut Lab 选区'],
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
      env: {
        COCUT_NODE: process.execPath,
        ...(process.env.COCUT_LAB_HOME ? { COCUT_LAB_HOME: resolve(process.env.COCUT_LAB_HOME) } : {}),
      },
      args: [launcher, '--app'],
    },
  },
}
const tempLauncher = launcher + '.' + process.pid
await copyFile(join(import.meta.dirname, 'launcher.mjs'), tempLauncher)
await rename(tempLauncher, launcher)
await activate(directory, resolve(import.meta.dirname, '..'))
await save(plugin, 'mcp.json', config)
if (!existing) cli('marketplace', 'add', directory)
const installed = cli('add', id)
assert.equal(installed.pluginId, id)
assert.deepEqual(JSON.parse(await readFile(join(installed.installedPath, 'mcp.json'), 'utf8')), config)
const found = cli('list', '--marketplace', market).installed.find((item) => item.pluginId === id)
assert(found?.enabled && found.version === version, '插件未更新至 ' + version)
console.log(id, found.version, '已启用', installed.installedPath)
console.log('请在 Codex 设置 → Hooks 审阅 CoCut Lab 的视频结果提示。')
