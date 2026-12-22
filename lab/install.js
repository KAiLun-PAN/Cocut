import { setup } from './setup.js'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile, copyFile, chmod } from 'node:fs/promises'
import { join, resolve } from 'node:path'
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
const project = await setup(process.argv.slice(2))
console.log('CoCut Lab', project.created ? '已创建示例' : '已连接', project.project, 'v' + project.version)
for (const d of [plugin, catalog]) await mkdir(d, { recursive: true })
const save = (folder, file, obj) =>
  writeFile(join(folder, file), JSON.stringify(obj, null, 2) + '\n', { mode: 0o600 })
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
  version: '0.7.1',
  description: 'Open CoCut Lab and attach a timecoded frame or timeline range to this conversation.',
  extensions: {
    'com.openai': {
      interface: {
        displayName: 'CoCut Lab',
        developerName: 'CoCut',
        shortDescription: '在对话中引用单帧画面、时间点与多轨片段',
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
      args: [join(import.meta.dirname, 'mcp.js'), '--app'],
    },
  },
}
await save(plugin, 'mcp.json', config)
if (!existing) cli('marketplace', 'add', directory)
const installed = cli('add', id)
assert.equal(installed.pluginId, id)
assert.deepEqual(JSON.parse(await readFile(join(installed.installedPath, 'mcp.json'), 'utf8')), config)
const found = cli('list', '--marketplace', market).installed.find((item) => item.pluginId === id)
assert(found?.enabled && found.version === '0.7.1', '插件未更新至 0.7.1')
console.log(id, found.version, '已启用', installed.installedPath)
