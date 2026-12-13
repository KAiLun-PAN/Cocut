import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { realpath, mkdtemp, writeFile, rm, mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  appUri,
  desktopDrafts,
  desktopInstalled,
  desktopManifest,
  installDesktop,
  pluginId,
} from '../lib/desktop.js'
import { references } from '../public/references.js'

test('local desktop catalog binds only the chosen directory and dry run does not install', async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'cocut test ')))
  const original = process.env.COCUT_HOME
  process.env.COCUT_HOME = dir
  t.after(async () => {
    if (original === undefined) delete process.env.COCUT_HOME
    else process.env.COCUT_HOME = original
    await rm(dir, { recursive: true, force: true })
  })
  const bin = fileURLToPath(new URL('../bin/cocut.js', import.meta.url))
  for (const args of [[], ['one.mp4'], ['one.mp4', 'two.mp4']]) {
    const text = execFileSync(process.execPath, [bin, 'studio', ...args, '--app', '--dry-run'], {
      cwd: dir,
      timeout: 7000,
      encoding: 'utf8',
    })
    assert.equal(JSON.parse(text).root, dir)
    assert.deepEqual(await readdir(dir), [])
  }
  const preview = await installDesktop(dir, true)
  assert.equal(preview.appUri, appUri)
  assert.equal(preview.commands[1].at(-1), pluginId)
  assert.deepEqual(await readdir(dir), [])
  const stored = join(dir, 'desktop'),
    directory = join(stored, 'plugins', 'cocut')
  const files = desktopManifest(dir, false)
  const cfg = files['plugins/cocut/mcp.json']
  const transport = cfg.mcpServers['cocut-studio']
  const windows = process.platform === 'win32'
  assert.equal(transport.command, windows ? 'node' : './cocut-node')
  assert.deepEqual(transport.env, { COCUT_HOME: dir, ...(windows ? {} : { COCUT_NODE: process.execPath }) })
  assert.deepEqual(transport.args, [bin, 'mcp', '--root', dir, '--share'])
  assert.deepEqual(desktopManifest(dir, true)['plugins/cocut/mcp.json'].mcpServers['cocut-studio'].args, [
    '${PLUGIN_ROOT}/studio-link.mjs',
    dir,
    '--panel',
  ])
  assert.ok(!JSON.stringify(files).includes('127.0.0.1'))
  assert.equal(await desktopInstalled(dir), false)
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(stored, 'studio-binding.json'),
    JSON.stringify({ root: dir, pluginId, directory, installed: true })
  )
  await writeFile(join(directory, 'mcp.json'), JSON.stringify(cfg))
  assert.equal(await desktopInstalled(dir), true)
  assert.equal(await desktopInstalled(stored), false)
  await rm(join(directory, 'mcp.json'))
  assert.equal(await desktopInstalled(dir), false)
})

test('desktop handle is single-use, short lived, bound to project, version and media', (t) => {
  const id = randomUUID(),
    job = { id, p: { version: 2 }, status: 'ready' }
  const state = {
    id,
    name: 'private.mov',
    version: 2,
    revision: 1,
    analysis: { meta: { fps: 30, rate: '30/1' } },
    edit: { spans: [{ at: 0, from: 10, to: 40 }] },
    assets: [],
  }
  const ref = references({ state, draft: state.edit })[1].ref
  const input = { version: 2, revision: 1, refs: [ref], note: '剪短开头' }
  const store = desktopDrafts()
  t.after(() => store.close())
  const create = () => {
    const { url } = store.open(job, state, input)
    const link = new URL(url)
    assert.equal(url.split('?')[0], appUri)
    assert.deepEqual([...link.searchParams.keys()], ['path'])
    const path = link.searchParams.get('path')
    assert.match(path, new RegExp('^/open/' + id + '/[a-f0-9]{36}$'))
    return { token: path.split('/').at(-1) }
  }
  const handle = create()
  assert.throws(() => store.take({ ...job }, state, handle))
  assert.deepEqual(store.take(job, state, handle), { project: id, ...input })
  assert.throws(() => store.take(job, state, handle))
  assert.throws(() => store.take(job, { ...state, revision: 2 }, create()))
  assert.throws(() => store.open(job, state, { ...input, note: 'a'.repeat(2001) }))
  assert.throws(() => store.open(job, state, { ...input, refs: [{ ...ref, unsaved: true }] }))
  const stale = create()
  for (let i = 0; i < 16; i++) create()
  assert.throws(() => store.take(job, state, stale))
  const dead = create(),
    now = Date.now()
  t.mock.method(Date, 'now', () => now + 120001)
  assert.throws(() => store.take(job, state, dead))
})
