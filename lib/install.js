// The host owns registration and trust. Keep a single, inspectable stdio
// command, including the explicit media boundary, for all clients.
import { spawnSync } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { configureFollow } from './follow.js'

export function registration(host, transport) {
  const { command, args } = transport
  if (host === 'openclaw')
    return {
      get: ['mcp', 'show', 'cocut', '--json'],
      add: ['mcp', 'add', 'cocut', '--command', command, ...args.map((a) => '--arg=' + a)],
    }
  if (!['codex', 'claude'].includes(host)) throw Error('Choose install codex, claude, openclaw or stdio')
  return {
    get: ['mcp', 'get', 'cocut', ...(host === 'codex' ? ['--json'] : [])],
    add: [
      'mcp',
      'add',
      ...(host === 'claude' ? ['--transport', 'stdio', '--scope', 'local'] : []),
      'cocut',
      '--',
      command,
      ...args,
    ],
  }
}
function matches(host, text, spec) {
  if (host === 'claude') {
    // The CLI renders arguments as a single line, even for paths with spaces.
    const lines = text.split('\n').map((l) => l.trim())
    return lines.includes('Command: ' + spec.command) && lines.includes('Args: ' + spec.args.join(' '))
  }
  const data = JSON.parse(text)
  const transport = host === 'codex' ? data.transport : data
  return (
    data.enabled !== false &&
    transport?.command === spec.command &&
    Array.isArray(transport.args) &&
    JSON.stringify(transport.args) === JSON.stringify(spec.args)
  )
}

export async function installMcp(host, { root, connect, asr, follow, dryRun = false }) {
  if (!root?.trim()) throw Error('Specify --root /path/to/footage')
  if (connect && asr) throw Error('Use --asr on the running Studio')
  if (follow && !['codex', 'claude'].includes(host))
    throw Error('Project selection hooks require Codex or Claude Code.')
  if (follow && asr) throw Error('Use a shared Studio for selection hooks.')
  root = await realpath(root)
  if (!(await stat(root)).isDirectory()) throw Error('Expected media directory')
  const spec = {
    command: process.execPath,
    args: [
      fileURLToPath(new URL('../bin/cocut.js', import.meta.url)),
      'mcp',
      '--root',
      root,
      connect ? '--connect' : asr ? '--asr' : '--share',
    ],
  }
  if (host === 'stdio') return { mcpServers: { cocut: spec } }
  const { get, add } = registration(host, spec)
  const hook = { workspace: follow, directory: join(root, '.cocut'), host }
  if (follow) await configureFollow({ ...hook, dryRun: true })
  if (dryRun) return { host, command: [host, ...add], followWorkspace: follow }
  const run = (args) => {
    const result = spawnSync(host, args, {
      encoding: 'utf8',
      timeout: 90000,
      windowsHide: true,
      env: { ...process.env, NO_COLOR: '1' },
    })
    if (result.error) throw result.error
    if (result.signal) throw Error(host + ' stopped before completing registration')
    return result
  }
  const existing = run(get)
  const registered = existing.status === 0
  if (!registered) {
    // A failed lookup can also indicate a broken host configuration or an
    // older CLI. Never overwrite a server after an ambiguous lookup failure.
    if (
      !/No MCP server (?:named|found)|No server (?:found|named)|not found in .*configuration/i.test(
        existing.stdout + '\n' + existing.stderr
      )
    )
      throw Error(
        'Cannot verify existing registration. Inspect ' +
          host +
          ' ' +
          get.join(' ') +
          ' or use install stdio.'
      )
    if (run(add).status !== 0) throw Error('Could not register cocut. Check ' + host + ' mcp add --help.')
  }
  const result = registered ? existing : run(get)
  if (result.status !== 0 || !matches(host, result.stdout, spec))
    throw Error(
      'A different or disabled cocut registration may exist. Inspect ' +
        host +
        ' ' +
        get.join(' ') +
        ' before changing it.'
    )
  if (follow) await configureFollow(hook)
  return {
    host,
    server: 'cocut',
    root,
    registered: true,
    created: !registered,
    followWorkspace: follow,
    next: [
      ...(follow ? ['Review the local UserPromptSubmit hook in ' + host + '.'] : []),
      ...(connect ? ['Keep the chosen Studio running.'] : []),
      'Reconnect your host. Call swarm_studio or swarm_open with demo=true and multitrack=true.',
    ],
  }
}
