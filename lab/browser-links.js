// A single loopback listener per installation. Delivery starts no UI. Each
// link grants access to one project, independent of the default timeline.
import { spawn } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { readFile, mkdir, rmdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import pkg from '../package.json' with { type: 'json' }
import { home } from './studio.js'

export const descriptor = join(home, 'browser.json')
export const browserVersion = pkg.version
// Raised when the listener gains routes the page depends on. An installation
// updated in place keeps its version, yet must not keep serving the new page
// from a listener that lacks them.
export const browserApi = 5
export const originFor = (port) => 'http://127.0.0.1:' + port
export const signature = (secret, scope) => createHmac('sha256', secret).update(scope).digest('hex')
export const browserPath = (secret, project) =>
  '/cocut/' + project + '/' + signature(secret, 'project/' + project) + '/'

export async function settings() {
  try {
    const value = JSON.parse(await readFile(descriptor, 'utf8'))
    if (
      Number.isInteger(value.port) &&
      value.port > 1023 &&
      value.port <= 65535 &&
      /^[a-f0-9]{64}$/.test(value.secret)
    )
      return value
    throw Error('CoCut 浏览器配置无效')
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
}
async function alive(info) {
  if (!info) return false
  // A recycled port must never receive an editing URL or the signing key.
  const nonce = randomBytes(16).toString('hex')
  try {
    const res = await fetch(originFor(info.port) + '/check/' + nonce, {
      redirect: 'error',
      signal: AbortSignal.timeout(1200),
    })
    return res.ok && res.headers.get('x-cocut') === signature(info.secret, 'check/' + nonce)
  } catch {
    return false
  }
}

// A previous conversation may outlive an upgrade. Only move forward between
// stable releases. An unknown version is not a reason to restart a live app.
function outdated(info) {
  if (info && (info.api ?? 1) < browserApi) return true
  const stable = /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/
  if (typeof info?.version !== 'string' || !stable.test(info.version) || !stable.test(browserVersion))
    return false
  const parts = info.version.split('.')
  for (const [i, n] of browserVersion.split('.').entries()) if (n !== parts[i]) return +n > +parts[i]
  return false
}

function browserEnv() {
  const env = { COCUT_LAB_HOME: home }
  // Do not forward the MCP host's credentials or Node startup options.
  for (const key of [
    'HOME',
    'PATH',
    'LANG',
    'TMPDIR',
    'TEMP',
    'TMP',
    'SYSTEMROOT',
    'USERPROFILE',
    'LOCALAPPDATA',
    'COCUT_STUDIO_CACHE',
    'COCUT_STUDIO_PROJECT',
    'COCUT_LAB',
    'FFMPEG_PATH',
    'FFPROBE_PATH',
  ])
    if (process.env[key] !== undefined) env[key] = process.env[key]
  return env
}

export async function ensureBrowser(resumeOnly = false) {
  const old = await settings()
  if (resumeOnly && !old) return
  if (!old?.retiring && !outdated(old) && (await alive(old))) return old
  const lock = descriptor + '.starting'
  await mkdir(home, { recursive: true, mode: 0o700 })
  for (let i = 0; ; i++) {
    try {
      await mkdir(lock)
      break
    } catch (e) {
      if (e.code !== 'EEXIST' || i >= 100) throw Error('CoCut 浏览窗服务启动超时')
      if (Date.now() - (await stat(lock).catch(() => ({}))).mtimeMs > 30000)
        await rmdir(lock).catch(() => {})
      await wait(100)
    }
  }
  try {
    const previous = await settings()
    const replace = await alive(previous)
    if (replace && !outdated(previous) && !previous.retiring) return previous
    const args = [join(import.meta.dirname, 'standalone.js'), '--links']
    if (replace) args.push('--replace')
    const child = spawn(process.execPath, args, {
      detached: true,
      stdio: 'ignore',
      cwd: home,
      env: browserEnv(),
    })
    let failed
    child.on('error', (error) => {
      failed = error
    })
    child.unref()
    for (let i = 0; i < 80; i++) {
      await wait(100)
      if (failed || child.exitCode !== null) break
      const info = await settings()
      if (info?.pid === child.pid && (await alive(info))) return info
    }
    throw Error('无法启动 CoCut 本机浏览窗服务，请检查端口和安装状态')
  } finally {
    await rmdir(lock)
  }
}
export async function browserUrl(project) {
  const { port, secret } = await ensureBrowser()
  return originFor(port) + browserPath(secret, project)
}
