import { activate } from './launcher.mjs'
import { existsSync } from 'node:fs'
import { readFile, copyFile, rename, mkdir } from 'node:fs/promises'
import { join, resolve, isAbsolute, basename } from 'node:path'
import { homedir } from 'node:os'
import { installAgents, report, runner, serverSpec, server, stableNode } from './agents.js'
import pkg from '../package.json' with { type: 'json' }

// Installer flags come first. Everything else selects the project, as before.
const flags = { agents: undefined, print: false, remove: false }
const rest = []
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i]
  if (arg === '--print') flags.print = true
  else if (arg === '--remove') flags.remove = true
  else if (arg === '--agents') flags.agents = (argv[++i] || '').split(',').filter(Boolean)
  else if (arg.startsWith('--agents=')) flags.agents = arg.slice(9).split(',').filter(Boolean)
  else rest.push(arg)
}
const directory = join(homedir(), '.cocut', 'lab-desktop')
const plugin = join(directory, 'plugins', server)
// Old development installs stored relative project bindings under their checkout.
// Preserve that directory (including selections and undo receipts) on migration.
const oldConfig = await readFile(join(plugin, 'mcp.json'), 'utf8').catch((e) => {
  if (e.code !== 'ENOENT') throw e
})
const old = oldConfig && JSON.parse(oldConfig).mcpServers?.[server]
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
const source = resolve(import.meta.dirname, '..')
// What the server would pick with no variable set.
const fallback =
  basename(resolve(source, '..')) === '@kailun-pan' ? join(directory, 'state') : join(source, 'runs')
const launcher = join(directory, 'launcher.mjs')
// An assistant may run this on a Node of its own. Every other agent gets one
// that outlives that app.
const runtime = stableNode(process.execPath, { previous: old?.env?.COCUT_NODE })
const ctx = {
  home: homedir(),
  env: process.env,
  dir: directory,
  source,
  node: runtime.node,
  launcher,
  // Name the state for every host that can pass it. An update that moves
  // the package must keep reading the same projects and selections.
  state: process.env.COCUT_LAB_HOME,
  needsEnv: process.env.COCUT_LAB_HOME !== fallback,
  stateHome: process.env.COCUT_LAB_HOME,
  version: pkg.version,
  run: runner(),
}
ctx.spec = serverSpec(ctx)
try {
  if (flags.remove) {
    console.log(report(await installAgents(ctx, { only: flags.agents, remove: true })))
    console.log('本机工程、素材和成片都保留在原处。')
  } else {
    const { setup } = await import('./setup.js')
    const project = await setup(rest)
    console.log('CoCut', project.created ? '已创建示例' : '已连接', project.project, 'v' + project.version)
    await mkdir(directory, { recursive: true })
    const tempLauncher = launcher + '.' + process.pid
    await copyFile(join(import.meta.dirname, 'launcher.mjs'), tempLauncher)
    await rename(tempLauncher, launcher)
    await activate(directory, ctx.source)
    const rows = flags.print ? [] : await installAgents(ctx, { only: flags.agents })
    const ready = rows.filter((r) => r.status === 'ready')
    const { registerAgents } = await import('./attach.js')
    await registerAgents(
      ctx.stateHome,
      ready.map(({ id, name, attach }) => ({ id, name, attach }))
    )
    console.log(report(rows, ctx.spec))
    if (!runtime.shared)
      console.log(
        '\n注意：这台电脑上没有找到独立安装的 Node.js 22.14 或更新版本，这次用的是当前应用自带的 ' +
          runtime.node +
          '。该应用更新或卸载后 CoCut 可能无法启动。安装 Node.js 后重新运行一次即可。'
      )
    if (ready.length)
      console.log(
        '\n下一步：重新打开 ' +
          ready.map((r) => r.name).join('、') +
          '，说“打开 CoCut”。在剪辑台里选中片段或框选画面，再回到对话直接说怎么改。'
      )
    else if (!flags.print) {
      console.log('\n没有自动接入任何 Agent。CoCut 本身已安装好，按上面的配置手动接入即可使用。')
      if (rows.some((r) => r.status === 'failed')) process.exitCode = 1
    }
  }
} catch (e) {
  console.error('CoCut 安装没有完成：' + e.message)
  process.exitCode = 1
}
