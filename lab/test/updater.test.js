import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { activate, checkUpdate } from '../launcher.mjs'

const run = promisify(execFile)
const api = 'https://api.github.com/repos/KAiLun-PAN/Cocut/releases/latest'
const version = '0.10.0'
const name = 'cocut-lab-v' + version + '.tgz'
const download = 'https://github.com/KAiLun-PAN/Cocut/releases/download/v' + version + '/' + name
const cdn = 'https://release-assets.githubusercontent.com/example'
const entry = `
if (!process.argv.includes('--app')) throw Error('missing --app')
if (process.env.COCUT_STUDIO_PROJECT) throw Error('smoke must not access real projects')
for await (const line of (await import('node:readline')).createInterface({input: process.stdin})) {
  const {id, method} = JSON.parse(line)
  if (!id) continue
  const result = method === 'initialize'
    ? {serverInfo: {name: 'cocut-lab', version: '0.10.0'}}
    : {tools: [{ name: 'cocut_lab_panel' }]}
  console.log(JSON.stringify({jsonrpc: '2.0', id, result}))
}`

async function fixture(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'cocut updater-')))
  const dir = join(home, '.cocut', 'lab-desktop')
  const versions = join(home, '.cocut', 'versions')
  const file = join(dir, 'current.json')
  const launcher = join(dir, 'launcher.mjs')
  const env = { PATH: process.env.PATH, HOME: home, COCUT_LAB_AUTO_UPDATE: '0' }
  const restore = {
    HOME: process.env.HOME,
    COCUT_LAB_AUTO_UPDATE: process.env.COCUT_LAB_AUTO_UPDATE,
    COCUT_STUDIO_PROJECT: process.env.COCUT_STUDIO_PROJECT,
  }
  process.env.HOME = home
  delete process.env.COCUT_LAB_AUTO_UPDATE
  process.env.COCUT_STUDIO_PROJECT = join(home, 'private')
  t.after(async () => {
    for (const [key, value] of Object.entries(restore)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(home, { recursive: true, force: true })
  })
  const make = async (v, js) => {
    const root = join(home, 'package-' + v)
    await mkdir(join(root, 'lab'), { recursive: true })
    const dependencies = {}
    for (const binary of ['ffmpeg', 'ffprobe']) {
      const name = '@' + binary + '-installer/' + process.platform + '-' + process.arch
      const folder = join(root, 'node_modules', name)
      dependencies[name] = '1.0.0'
      await mkdir(folder, { recursive: true })
      await writeFile(join(folder, 'package.json'), JSON.stringify({ name, version: '1.0.0' }))
      await writeFile(join(folder, binary), 'fixture', { mode: 0o600 })
    }
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({
        name: '@kailun-pan/cocut',
        version: v,
        type: 'module',
        scripts: { postinstall: 'exit 1' },
        dependencies,
        bundledDependencies: Object.keys(dependencies),
      })
    )
    await writeFile(join(root, 'lab', 'mcp.js'), js)
    await copyFile(new URL('../launcher.mjs', import.meta.url), join(root, 'lab', 'launcher.mjs'))
    await writeFile(
      join(root, 'lab', 'install.js'),
      'console.log(JSON.stringify({ args: process.argv.slice(2), binding: process.env.COCUT_LAB_HOME }))'
    )
    return root
  }
  const pack = async (v = version, js = entry) => {
    const cwd = await make(v, js)
    const { stdout } = await run('npm', ['pack', '--silent', '--ignore-scripts', '--offline'], { cwd, env })
    return readFile(join(cwd, stdout.trim()))
  }
  const old = await activate(dir, await make('0.9.0', "console.log('old')"))
  await copyFile(new URL('../launcher.mjs', import.meta.url), launcher)
  const cli = (arg, input = '') => {
    const child = run(process.execPath, [launcher, arg], { env, cwd: home, timeout: 5000 })
    child.child.stdin.end(input)
    return child
  }
  const state = async () => JSON.parse(await readFile(file, 'utf8'))
  return { home, dir, versions, old, cli, pack, state }
}

function release(bytes, overrides = {}) {
  const hash = createHash('sha256').update(bytes).digest('hex')
  const metadata = {
    tag_name: 'v' + version,
    draft: false,
    prerelease: false,
    assets: [
      { name, digest: 'sha256:' + hash, browser_download_url: 'https://example.invalid/file' },
      { name: name + '.sha256' },
    ],
    ...overrides,
  }
  return async (url, options) => {
    assert.equal(options.redirect, 'manual')
    assert.deepEqual(options.headers, { 'User-Agent': 'CoCut-Lab-Updater' })
    assert.ok(options.signal instanceof AbortSignal)
    if (url === api) return Response.json(metadata)
    if (url === download + '.sha256') return new Response(hash + '  ' + name + '\n')
    if (url === download) return Response.redirect(cdn, 302)
    if (url === cdn) return new Response(bytes)
    assert.fail('unexpected URL ' + url)
  }
}

test('升级通过 npm pack、安装及 MCP 验证，保留旧版和工程，回退会暂停自动升级', async (t) => {
  const { dir, versions, old, cli, pack, state } = await fixture(t)
  const binding = join(dir, 'state', 'studio-binding.json')
  await mkdir(join(dir, 'state'))
  await writeFile(binding, 'unchanged')
  const request = release(await pack())
  assert.equal((await cli('--app')).stdout, 'old\n')
  const result = await checkUpdate(dir, { request })
  const current = { root: join(versions, 'v' + version, 'node_modules', '@kailun-pan', 'cocut'), version }
  assert.deepEqual(result, { status: 'installed', current, previous: old })
  assert.deepEqual(await state(), { current, previous: old })
  assert.deepEqual(await readdir(versions), ['v' + version])
  const reply = await cli('--app', '{"id":1,"method":"initialize"}\n')
  assert.equal(JSON.parse(reply.stdout).result.serverInfo.version, version)
  assert.equal(reply.stderr, '')
  assert.equal((await checkUpdate(dir, { request })).status, 'skipped')
  assert.equal((await checkUpdate(dir, { request, force: true })).status, 'up-to-date')
  assert.equal((await cli('--rollback')).stdout, '')
  assert.deepEqual(await state(), { current: old, previous: current })
  assert.equal((await cli('--app')).stdout, 'old\n')
  await rm(join(dir, 'last-check.json'))
  assert.equal((await checkUpdate(dir, { request })).status, 'skipped')
  assert.equal(JSON.parse((await cli('--status')).stderr).autoUpdate, false)
  assert.equal(await readFile(binding, 'utf8'), 'unchanged')
})

test('版本不符或 MCP 无法启动时丢弃安装目录，旧入口可用', async (t) => {
  const { dir, versions, old, cli, state, pack } = await fixture(t)
  const attempt = (bytes) => checkUpdate(dir, { force: true, request: release(bytes) })
  await assert.rejects(attempt(await pack('0.9.9')), /版本不匹配/)
  await assert.rejects(attempt(await pack(version, "console.log('{}')")), /MCP/)
  await assert.rejects(attempt(Buffer.from('bad archive')), /npm/)
  assert.deepEqual(await state(), { current: old })
  assert.deepEqual(await readdir(versions), [])
  assert.equal((await cli('--app')).stdout, 'old\n')
})

test('拒绝不安全的重定向、摘要不匹配、非稳定版本及降级', async (t) => {
  const { dir, state, old } = await fixture(t)
  const fake = (overrides) => release('archive', overrides)
  const attempt = (request) => checkUpdate(dir, { force: true, request })
  for (const overrides of [
    { draft: true },
    { prerelease: true },
    { tag_name: 'v0.11.0-beta' },
    { tag_name: 'v../x' },
  ])
    await assert.rejects(attempt(fake(overrides)), /稳定版本/)
  await assert.rejects(attempt(fake({ assets: [] })), /缺少/)
  await assert.rejects(
    attempt((url, options) =>
      url === download
        ? Response.redirect('https://release-assets.githubusercontent.com.example.invalid/x', 302)
        : fake()(url, options)
    ),
    /重定向/
  )
  await assert.rejects(
    attempt((url, options) => (url === cdn ? new Response('bad') : fake()(url, options))),
    /校验失败/
  )
  assert.equal((await attempt(fake({ tag_name: 'v0.8.99' }))).status, 'up-to-date')
  assert.deepEqual(await state(), { current: old })
})

test('并发时只检查一次，离线和残留锁不阻塞启动，10 分钟内不重试', async (t) => {
  const { dir, state, old, cli } = await fixture(t)
  const lock = join(dir, '.update-lock')
  await mkdir(lock)
  await utimes(lock, new Date(0), new Date(0))
  const entered = Promise.withResolvers()
  const wait = Promise.withResolvers()
  const request = async () => {
    entered.resolve()
    return wait.promise
  }
  const first = checkUpdate(dir, { request })
  await entered.promise
  const second = checkUpdate(dir, { request })
  await assert.rejects(second, /正在更新/)
  assert.equal((await cli('--app')).stdout, 'old\n')
  wait.reject(Error('offline'))
  await assert.rejects(first, /offline/)
  assert.deepEqual(await state(), { current: old })
  assert.equal((await checkUpdate(dir, { request })).status, 'skipped')
})

test('当前文件损坏时继续使用上一版，重复激活不覆盖备份', async (t) => {
  const { dir, old, cli, pack, state } = await fixture(t)
  const { current } = await checkUpdate(dir, { request: release(await pack()) })
  await activate(dir, current.root)
  assert.deepEqual(await state(), { current, previous: old })
  await rm(join(current.root, 'lab', 'mcp.js'))
  const { stdout, stderr } = await cli('--app')
  assert.equal(stdout, 'old\n')
  assert.match(stderr, /上一版/)
})

test('后台检查不会占用 MCP 管道，当前启动无需等待网络响应', async (t) => {
  const { home, dir, old, state } = await fixture(t)
  const mock = join(home, 'network.mjs')
  const gate = join(home, 'respond')
  await writeFile(
    mock,
    `
    import { existsSync } from 'node:fs'
    import { setTimeout as wait } from 'node:timers/promises'
    globalThis.fetch = async () => {
      for (let i = 0; i < 200; i++) {
        if (existsSync(${JSON.stringify(gate)}))
          return Response.json({tag_name: 'v0.9.0', draft: false, prerelease: false})
        await wait(25)
      }
      throw Error('MCP did not close')
    }
  `
  )
  const env = { HOME: home, PATH: process.env.PATH, NODE_OPTIONS: '--import=' + pathToFileURL(mock).href }
  const result = await run(process.execPath, [join(dir, 'launcher.mjs'), '--app'], { env, timeout: 3000 })
  assert.equal(result.stdout, 'old\n')
  assert.equal(result.stderr, '')
  await writeFile(gate, '')
  const status = join(dir, 'last-check.json')
  for (let i = 0; i < 100; i++) {
    const files = await readdir(dir)
    if (files.includes('last-check.json') && !files.includes('.update-lock')) break
    await wait(25)
  }
  assert.equal(JSON.parse(await readFile(status, 'utf8')).status, 'up-to-date')
  assert.deepEqual(await state(), { current: old })
})

test('独立引导入口首次安装和重装都转交插件参数和绑定，支持符号链接', async (t) => {
  const { home, dir, pack, state } = await fixture(t)
  const script = join(home, 'install-cocut.mjs')
  const mock = join(home, 'github.mjs')
  await copyFile(join(dir, 'launcher.mjs'), script)
  await rm(dir, { recursive: true })
  const link = join(home, 'link.mjs')
  await symlink(script, link)
  const bytes = await pack()
  const hash = createHash('sha256').update(bytes).digest('hex')
  const metadata = {
    tag_name: 'v' + version,
    draft: false,
    prerelease: false,
    assets: [{ name }, { name: name + '.sha256' }],
  }
  await writeFile(
    mock,
    `
    globalThis.fetch = async (url) => {
      if (url === '${api}') return Response.json(${JSON.stringify(metadata)})
      if (url === '${download}.sha256') return new Response('${hash}  ${name}')
      if (url === '${download}') return new Response(Buffer.from('${bytes.toString('base64')}', 'base64'))
      throw Error('unexpected URL')
    }
  `
  )
  const binding = join(home, 'existing state')
  const install = async (...args) => {
    const result = await run(
      process.execPath,
      ['--import', pathToFileURL(mock).href, link, '--install', ...args],
      {
        env: { HOME: home, PATH: process.env.PATH, COCUT_LAB_HOME: binding },
        cwd: home,
        timeout: 10_000,
      }
    )
    assert.deepEqual(JSON.parse(result.stdout), { args, binding })
    return state()
  }
  const initial = await install('--project', join(home, 'my project'))
  assert.equal(initial.current.version, version)
  assert.deepEqual(await install(), initial)
})
