// Copied to ~/.cocut/lab-desktop. Keep this entry independent of the active package.
import { execFile, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { constants, existsSync, realpathSync } from 'node:fs'
import {
  access,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from 'node:fs/promises'
import { createRequire } from 'node:module'
import { devNull, homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const repo = 'KAiLun-PAN/Cocut'
const packageName = '@kailun-pan/cocut'
const launcher = fileURLToPath(import.meta.url)
const run = promisify(execFile)
const read = async (path) => JSON.parse(await readFile(path, 'utf8'))
const state = (dir) => join(dir, 'current.json')
const checked = (dir) => join(dir, 'last-check.json')
const disabled = (dir) => join(dir, 'no-auto-update')
const entry = (root) => join(root, 'lab', 'mcp.js')
const stable = (s) => typeof s === 'string' && /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(s)
function newer(a, b) {
  const parts = b.split('.')
  for (const [i, n] of a.split('.').entries()) if (n !== parts[i]) return +n > +parts[i]
  return false
}

async function save(file, value) {
  const tmp = file + '.' + randomUUID()
  await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  await rename(tmp, file)
}

async function withLock(dir, task) {
  const lock = join(dir, '.update-lock')
  try {
    await mkdir(lock)
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
    // Downloads, npm and smoke all have deadlines well below this limit.
    if (Date.now() - (await lstat(lock)).mtimeMs < 600_000) throw Error('CoCut 正在更新')
    await rmdir(lock)
    await mkdir(lock)
  }
  try {
    return await task()
  } finally {
    await rmdir(lock)
  }
}

async function inspect({ root, version }) {
  if (!isAbsolute(root)) throw Error('安装路径无效')
  root = await realpath(root)
  const pkg = await read(join(root, 'package.json'))
  if (
    pkg.name !== packageName ||
    !stable(pkg.version) ||
    (version !== undefined && pkg.version !== version)
  )
    throw Error('CoCut 安装包名称或版本不匹配')
  if (!(await lstat(entry(root))).isFile()) throw Error('CoCut 入口无效')
  return { root, version: pkg.version }
}

export async function activate(dir, root) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  return withLock(dir, async () => {
    const current = await inspect({ root })
    const prior = await read(state(dir)).catch(() => ({}))
    const previous = prior.current?.root === current.root ? prior.previous : prior.current
    await save(state(dir), { current, previous })
    return current
  })
}

async function rollback(dir) {
  return withLock(dir, async () => {
    const { current, previous } = await read(state(dir))
    if (!previous) throw Error('没有可回退的版本')
    const target = await inspect(previous)
    await writeFile(disabled(dir), '', { flag: 'a', mode: 0o600 })
    await save(state(dir), { current: target, previous: current })
    return { status: 'rolled-back', current: target, autoUpdate: false }
  })
}

const enabled = (dir) => process.env.COCUT_LAB_AUTO_UPDATE !== '0' && !existsSync(disabled(dir))
async function due(dir) {
  if (!enabled(dir)) return false
  const { at } = await read(checked(dir)).catch(() => ({}))
  const age = Date.now() - at
  return !(age >= 0 && age < 600_000)
}

// Release metadata never supplies executable URLs. GitHub redirects public
// assets to a short-lived CDN URL. Never send tokens, cookies or npm settings.
async function download(request, url, limit, timeout, asset = false) {
  const options = {
    redirect: 'manual',
    signal: AbortSignal.timeout(timeout),
    headers: { 'User-Agent': 'CoCut-Lab-Updater' },
  }
  let res = await request(url, options)
  if (asset && [301, 302, 303, 307, 308].includes(res.status)) {
    await res.body?.cancel()
    const next = new URL(res.headers.get('location'))
    if (
      !['https://release-assets.githubusercontent.com', 'https://objects.githubusercontent.com'].includes(
        next.origin
      ) ||
      next.username ||
      next.password
    )
      throw Error('GitHub 下载重定向无效')
    res = await request(next.href, options)
  }
  if (res.status !== 200 || !res.body) {
    await res.body?.cancel()
    throw Error('GitHub 下载失败 HTTP ' + res.status)
  }
  const chunks = []
  let size = 0
  for await (const chunk of res.body) {
    size += chunk.length
    if (size > limit) throw Error('GitHub 下载超出大小限制')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size)
}

async function archive(request, release) {
  const name = 'cocut-lab-' + release.tag_name + '.tgz'
  const base = 'https://github.com/' + repo + '/releases/download/' + release.tag_name + '/' + name
  const asset = release.assets?.find((a) => a.name === name)
  if (!asset || !release.assets.some((a) => a.name === name + '.sha256'))
    throw Error('发布缺少安装包或 SHA256 文件')
  const line = (await download(request, base + '.sha256', 1024, 5000, true)).toString().trim()
  const hash = line.slice(0, 64)
  if (!/^[a-f0-9]{64}$/.test(hash) || !['  ' + name, ' *' + name].includes(line.slice(64)))
    throw Error('发布的 SHA256 文件无效')
  const bytes = await download(request, base, 64 * 1024 * 1024, 180_000, true)
  if (
    createHash('sha256').update(bytes).digest('hex') !== hash ||
    (asset.digest && asset.digest !== 'sha256:' + hash)
  )
    throw Error('CoCut SHA256 校验失败')
  return bytes
}

async function smoke(root, home, path) {
  const input = [
    {
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'cocut-updater', version: '1' },
      },
    },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list' },
  ]
  const probe = run(process.execPath, [entry(root), '--app'], {
    cwd: home,
    env: { PATH: path, HOME: home, COCUT_LAB_HOME: join(home, 'state') },
    timeout: 10_000,
    killSignal: 'SIGKILL',
  })
  probe.child.stdin.on('error', () => {})
  probe.child.stdin.end(
    input.map((message) => JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n').join('')
  )
  const { stdout } = await probe
  const replies = stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  const result = (id) => replies.find((r) => r.id === id)?.result
  if (
    result(1)?.serverInfo?.name !== 'cocut-lab' ||
    !result(2)?.tools?.some((t) => t.name === 'cocut_lab_panel')
  )
    throw Error('MCP 启动验证失败')
}

async function checkFiles(root, stage) {
  const require = createRequire(join(root, 'package.json'))
  for (const file of ['install.js', 'launcher.mjs']) {
    if (!(await lstat(join(root, 'lab', file))).isFile()) throw Error('缺少插件安装入口')
  }
  for (const binary of ['ffmpeg', 'ffprobe']) {
    const file = require.resolve(
      '@' + binary + '-installer/' + process.platform + '-' + process.arch + '/' + binary
    )
    const stat = await lstat(file)
    if (!stat.isFile()) throw Error(binary + ' 文件无效')
    if (stage) {
      if (!file.startsWith((await realpath(stage)) + sep)) throw Error(binary + ' 不在新安装目录中')
      // Replace the two upstream chmod u+x postinstall scripts.
      await chmod(file, stat.mode | 0o100)
    }
    await access(file, constants.X_OK)
  }
}

async function install(dir, version, bytes) {
  const versions = join(dirname(dir), 'versions')
  await mkdir(versions, { recursive: true, mode: 0o700 })
  const stage = await mkdtemp(join(versions, '.lab-'))
  const modules = join(stage, 'node_modules')
  const root = join(modules, packageName)
  const path = dirname(process.execPath) + delimiter + (process.env.PATH || '')
  try {
    const tarball = join(stage, 'cocut.tgz')
    await writeFile(tarball, bytes, { mode: 0o600, flag: 'wx' })
    await run(
      'npm',
      [
        'install',
        '--prefix',
        stage,
        '--no-save',
        '--no-package-lock',
        '--no-fund',
        '--no-audit',
        '--ignore-scripts',
        '--include=optional',
        '--prefer-offline',
        '--fetch-retries=1',
        '--userconfig=' + devNull,
        '--registry=https://registry.npmjs.org/',
        tarball,
      ],
      {
        cwd: stage,
        env: { PATH: path, HOME: process.env.HOME },
        timeout: 240_000,
        killSignal: 'SIGKILL',
      }
    ).catch((error) => {
      // Name the cause. The npm log itself can hold local paths.
      const code = String(error.stderr || '').match(/npm error code (\w+)/)?.[1]
      const reason = error.killed
        ? '下载依赖超过 4 分钟，请检查网络后重试'
        : error.code === 'ENOENT'
          ? '找不到 npm，请确认已安装 Node.js 22.14 或更新版本'
          : '错误码 ' + (code || '未知') + '，请检查能否访问 registry.npmjs.org'
      throw Error('npm 安装没有完成：' + reason)
    })
    await rm(tarball)
    await inspect({ root, version })
    await checkFiles(root, stage)
    await smoke(root, stage, path).catch(() => {
      throw Error('新版 MCP 启动验证失败')
    })
    let target = join(versions, 'v' + version)
    // Existing installs may be in active use, even after a manual rollback.
    if (existsSync(target)) target += '-' + randomUUID()
    await rename(stage, target)
    return { root: await realpath(join(target, 'node_modules', packageName)), version }
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

export async function checkUpdate(dir, { force = false, request = fetch, bootstrap = false } = {}) {
  if (bootstrap) await mkdir(dir, { recursive: true, mode: 0o700 })
  return withLock(dir, async () => {
    if (!force && !(await due(dir))) return { status: 'skipped' }
    const { current } = await read(state(dir)).catch((error) => {
      if (bootstrap && error.code === 'ENOENT') return {}
      throw error
    })
    if (current && !stable(current.version)) throw Error('本地版本无效')
    const at = Date.now()
    try {
      const url = 'https://api.github.com/repos/' + repo + '/releases/latest'
      const release = JSON.parse((await download(request, url, 1024 * 1024, 4000)).toString())
      const version = release.tag_name?.slice(1)
      if (
        release.draft !== false ||
        release.prerelease !== false ||
        !stable(version) ||
        release.tag_name !== 'v' + version
      )
        throw Error('GitHub 发布不是稳定版本')
      if (current && !newer(version, current.version)) {
        await inspect(current)
        if (bootstrap) await checkFiles(current.root)
        await save(checked(dir), { at, status: 'up-to-date' })
        return { status: 'up-to-date', current }
      }
      const next = await install(dir, version, await archive(request, release))
      await save(state(dir), { current: next, previous: current })
      await save(checked(dir), { at, status: 'installed' }).catch(() => {})
      return { status: 'installed', current: next, previous: current }
    } catch (error) {
      await save(checked(dir), { at, status: 'failed' }).catch(() => {})
      throw error
    }
  })
}

async function launch(dir) {
  const { current, previous } = await read(state(dir))
  const start = async (pkg) => import(pathToFileURL(entry((await inspect(pkg)).root)).href)
  try {
    await start(current)
  } catch (error) {
    if (!previous) throw error
    console.error('CoCut 当前版本启动失败，尝试上一版')
    await start(previous)
  }
  if (await due(dir)) {
    // No inherited MCP pipes. Closing the host cannot interrupt an installation.
    const child = spawn(process.execPath, [launcher, '--background-update'], {
      detached: true,
      cwd: dir,
      stdio: 'ignore',
    })
    child.on('error', () => {})
    child.unref()
  }
}

async function main(dir, command) {
  switch (command) {
    case '--install': {
      const home = join(homedir(), '.cocut', 'lab-desktop')
      const { current } = await checkUpdate(home, { force: true, bootstrap: true })
      const args = [join(current.root, 'lab', 'install.js'), ...process.argv.slice(3)]
      const [code] = await once(spawn(process.execPath, args, { stdio: 'inherit' }), 'exit')
      process.exitCode = code ?? 1
      return
    }
    case '--status':
      return {
        ...(await read(state(dir))),
        autoUpdate: enabled(dir),
        lastCheck: await read(checked(dir)).catch(() => null),
      }
    case '--check-update':
      return checkUpdate(dir, { force: true })
    case '--background-update':
      return checkUpdate(dir)
    case '--rollback':
      return rollback(dir)
    case undefined:
    case '--app':
      return launch(dir)
    default:
      throw Error('请使用 --install、--app、--status、--check-update 或 --rollback')
  }
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === launcher) {
  try {
    const result = await main(dirname(launcher), process.argv[2])
    if (result) console.error(JSON.stringify(result))
  } catch (error) {
    console.error('CoCut:', error.message)
    process.exitCode = 1
  }
}
