// Build the local catalog outside the media library. The bundle contains an
// icon, a stdio bridge and the one directory the user chose, never its content.
import { randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { access, chmod, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { studioTarget } from './studio-link.mjs'
import { captureReferences } from './draft.js'
import pkg from '../package.json' with { type: 'json' }

const marketplace = 'cocut-local'
export const pluginId = 'cocut@' + marketplace
export const appUri = 'codex://plugins/' + pluginId + '/app/swarm_studio'
const catalog = () => resolve(process.env.COCUT_HOME || join(homedir(), '.cocut'), 'desktop')
const registration = () => join(catalog(), 'studio-binding.json')

export async function desktopInstalled(root) {
  try {
    const binding = JSON.parse(await readFile(registration(), 'utf8'))
    if (binding.pluginId !== pluginId || binding.root !== root || !binding.installed || !binding.directory)
      return false
    const mcp = JSON.parse(await readFile(join(binding.directory, 'mcp.json'), 'utf8'))
    const args = mcp.mcpServers?.['cocut-studio']?.args
    return (
      Array.isArray(args) &&
      (args[1] === root ||
        (args[1] === 'mcp' && args[2] === '--root' && args[3] === root && args[4] === '--share'))
    )
  } catch {
    return false
  }
}

// Launch URLs contain no prompt, media path, or editor session capability.
// The opaque handle can only be redeemed within the same live Studio.
export function desktopDrafts() {
  const entries = new Map()
  function expire(key) {
    clearTimeout(entries.get(key)?.timer)
    entries.delete(key)
  }
  return {
    open(job, state, { note = '', ...body }) {
      if (typeof note !== 'string' || note.length > 2000) throw Error('草稿最多 2000 字')
      const { version, revision, refs } = captureReferences(job, state, body)
      if (refs.some((x) => x.unsaved)) throw Error('请先应用修改，再打开可剪')
      const token = randomBytes(18).toString('hex')
      if (entries.size >= 16) expire(entries.keys().next().value)
      const ttl = 120000
      entries.set(token, {
        job,
        body: { version, revision, refs },
        note,
        until: Date.now() + ttl,
        timer: setTimeout(() => expire(token), ttl).unref(),
      })
      return { url: appUri + '?path=' + encodeURIComponent('/open/' + job.id + '/' + token) }
    },
    take(job, state, { token }) {
      const item = entries.get(token)
      if (!item || item.job !== job || Date.now() >= item.until)
        throw Error('打开链接已失效，回原剪辑台重新打开即可')
      expire(token)
      return { ...captureReferences(job, state, item.body), note: item.note }
    },
    close() {
      for (const key of entries.keys()) expire(key)
    },
  }
}

// macOS GUI apps may not have Node on PATH, even when launched from a
// working CLI installation. The plugin spec allows an executable inside
// the plugin, but not an absolute command or a dependency on env.PATH.
const localLauncher = process.platform !== 'win32'
const nodeLauncher = '#!/bin/sh\nexec "$COCUT_NODE" "$@"\n'

export function desktopManifest(root, panelOnly) {
  const identity = {
    name: 'cocut',
    version: pkg.version,
    description:
      'Open the local Cocut timeline with a native Codex composer. Select media, edits or captions for context.',
    homepage: pkg.homepage,
    license: pkg.license,
    extensions: {
      'com.openai': {
        interface: {
          displayName: '可剪 Cocut',
          shortDescription: '在 Codex 中选素材、调时间线、剪视频',
          developerName: 'Cocut',
          category: 'Productivity',
          capabilities: panelOnly ? ['Read'] : ['Read', 'Write'],
          composerIcon: './cocut.svg',
          logo: './cocut.svg',
          defaultPrompt: ['打开可剪剪辑台', '查看我在可剪中选中的片段'],
        },
      },
    },
  }
  return {
    '.agents/plugins/marketplace.json': {
      name: marketplace,
      interface: { displayName: '可剪 Cocut' },
      plugins: [
        {
          name: 'cocut',
          source: { source: 'local', path: './plugins/cocut' },
          policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
          category: 'Productivity',
        },
      ],
    },
    'plugins/cocut/plugin.json': {
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      ...identity,
    },
    'plugins/cocut/mcp.json': {
      $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      mcpServers: {
        'cocut-studio': {
          type: 'stdio',
          command: localLauncher ? './cocut-node' : 'node',
          env: {
            ...(localLauncher ? { COCUT_NODE: process.execPath } : {}),
            ...(process.env.COCUT_HOME ? { COCUT_HOME: resolve(process.env.COCUT_HOME) } : {}),
          },
          // A standalone installation must answer tools/list before the
          // user opens an editor. Reuse the normal shared Studio startup.
          args: panelOnly
            ? ['${PLUGIN_ROOT}/studio-link.mjs', root, '--panel']
            : [
                fileURLToPath(new URL('../bin/cocut.js', import.meta.url)),
                'mcp',
                '--root',
                root,
                '--share',
              ],
        },
      },
    },
  }
}

// A project shortcut is portable across Studio restarts. Never put the
// loopback URL, frame capability, selection or source path in a document.
export async function writeShortcut(mediaRoot, directory, project) {
  const { url } = await studioTarget(await realpath(mediaRoot))
  const target = new URL('state', url)
  if (project !== undefined) target.searchParams.set('id', z.string().uuid().parse(project))
  const response = await fetch(target, { redirect: 'error', signal: AbortSignal.timeout(5000) })
  const id = response.ok && (await response.json()).id
  if (!z.string().uuid().safeParse(id).success || (project && project !== id))
    throw Error('Open this project in the connected Studio first.')
  const file = join(resolve(directory), 'Cocut-' + id.slice(0, 8) + '.cocut')
  const body = JSON.stringify({ cocut: 1, project: id }) + '\n'
  await mkdir(directory, { recursive: true })
  try {
    await writeFile(file, body, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (
      error.code !== 'EEXIST' ||
      (await realpath(file)) !== file ||
      (await stat(file)).size !== Buffer.byteLength(body) ||
      (await readFile(file, 'utf8')) !== body
    )
      throw error
  }
  return file
}

function cli(...args) {
  const { status, error, stdout, stderr } = spawnSync('codex', [...args, '--json'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 90000,
    maxBuffer: 8 * 1024 * 1024,
  })
  if (error) throw error
  if (status !== 0) throw Error(stderr.trim() || 'Codex could not complete ' + args.join(' '))
  return JSON.parse(stdout)
}

// Check only the explicit local binding, without starting a chat, reading
// selections, making a model request or dumping the user's other MCP settings.
export async function studioStatus(root) {
  try {
    const { url, key } = await studioTarget(root)
    const response = await fetch(new URL('desktop-status', url), {
      method: 'POST',
      headers: { 'X-Cocut': '1', 'X-Cocut-Producer': key },
      redirect: 'error',
      signal: AbortSignal.timeout(2000),
    })
    if (response.ok) {
      const data = await response.json()
      if (data?.studio === true) return data
    }
    const home = await fetch(url, { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(2000) })
    if (home.ok) return { studio: false, legacy: true }
  } catch {}
  return { studio: false }
}

export async function desktopStatus(mediaRoot) {
  const root = await realpath(mediaRoot)
  const active = await studioStatus(root)
  const local = await desktopInstalled(root)
  const inCatalog = cli('plugin', 'marketplace', 'list').marketplaces.some(
    (m) => m.name === marketplace && resolve(m.root) === catalog()
  )
  const found =
    inCatalog &&
    cli('plugin', 'list', '--marketplace', marketplace).installed.find((p) => p.pluginId === pluginId)
  return {
    plugin: found?.enabled ? found.version : null,
    bound: local,
    studio: active.studio,
    studioVersion: active.studioVersion || null,
    panelActivity: active.panelActivity || {},
    // A recorded handshake is not proof that the tab is still open.
    lastConnection: active.lastConnection || null,
    lastViewer: active.lastViewer || null,
    appUri,
  }
}

export async function writeDesktopBundle(dir, root, panelOnly) {
  const files = desktopManifest(root, panelOnly)
  const write = async (name, data) => {
    const file = join(dir, name)
    await mkdir(join(file, '..'), { recursive: true, mode: 0o700 })
    await writeFile(file, data, { mode: 0o600 })
  }
  for (const [file, data] of Object.entries(files)) await write(file, JSON.stringify(data, null, 2) + '\n')
  if (localLauncher) {
    await write('plugins/cocut/cocut-node', nodeLauncher)
    await chmod(join(dir, 'plugins/cocut/cocut-node'), 0o700)
  }
  await write(
    'plugins/cocut/studio-link.mjs',
    await readFile(new URL('./studio-link.mjs', import.meta.url))
  )
  await write('plugins/cocut/cocut.svg', await readFile(new URL('../public/cocut.svg', import.meta.url)))
  return files['plugins/cocut/mcp.json']
}

export async function installDesktop(mediaRoot, dryRun = false, follow) {
  if (!mediaRoot) throw Error('Specify the Studio --root')
  const root = await realpath(mediaRoot)
  if (!(await stat(root)).isDirectory()) throw Error('Expected media directory')
  const followWorkspace = follow ? await realpath(follow) : undefined
  if (followWorkspace && !(await stat(followWorkspace)).isDirectory())
    throw Error('Expected workspace directory')
  const dir = catalog()
  const commands = [
    ['plugin', 'marketplace', 'add', dir],
    ['plugin', 'add', pluginId],
  ]
  if (dryRun) return { root, commands, appUri, followWorkspace }
  const existing = cli('plugin', 'marketplace', 'list').marketplaces.find((m) => m.name === marketplace)
  if (existing && resolve(existing.root) !== dir)
    throw Error('Another directory already owns the cocut-local marketplace.')
  const tools = cli('mcp', 'list').find((m) => m.name === 'cocut' && m.enabled)
  const args = tools?.transport?.args || []
  const priorRoot = args.includes('--root') && args[args.indexOf('--root') + 1]
  const panelOnly = !!(
    (args.includes('--connect') || args.includes('--share')) &&
    priorRoot &&
    (await realpath(priorRoot).catch(() => null)) === root
  )
  const manifest = await writeDesktopBundle(dir, root, panelOnly)
  if (!existing) cli(...commands[0])
  const installation = cli(...commands[1])
  const installed = cli('plugin', 'list', '--marketplace', marketplace).installed.find(
    (p) => p.pluginId === pluginId
  )
  if (!installed?.enabled || installation.pluginId !== pluginId)
    throw Error('Verify the Cocut plugin in Codex.')
  const saved = JSON.parse(await readFile(join(installation.installedPath, 'mcp.json'), 'utf8'))
  if (JSON.stringify(saved) !== JSON.stringify(manifest))
    throw Error('Codex has an older Cocut binding. Reinstall the local plugin.')
  if (localLauncher) {
    const file = join(installation.installedPath, 'cocut-node')
    await access(file, constants.X_OK)
    if ((await readFile(file, 'utf8')) !== nodeLauncher) throw Error('Cocut launcher mismatch')
  }
  if (followWorkspace) {
    const { configureFollow } = await import('./follow.js')
    await configureFollow({ workspace: followWorkspace, directory: join(root, '.cocut') })
  }
  await writeFile(
    registration(),
    JSON.stringify({ root, pluginId, installed: true, directory: installation.installedPath }) + '\n',
    { mode: 0o600 }
  )
  return { pluginId, version: installed.version, root, panelOnly, appUri, followWorkspace }
}
