import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { encode } from '../../lib/media.js'

async function fixture(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'cocut-blender-')))
  const client = new Client({ name: 'blender-source-test', version: '1' })
  t.after(async () => {
    await client.close()
    const browser = await readFile(join(home, 'browser.json'), 'utf8').catch(() => null)
    if (browser) {
      const { pid } = JSON.parse(browser)
      if (Number.isInteger(pid) && pid > 1) {
        try {
          process.kill(pid, 'SIGTERM')
        } catch (e) {
          if (e.code !== 'ESRCH') throw e
        }
      }
    }
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  })
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(import.meta.dirname, '../mcp.js'), '--app'],
      env: { COCUT_LAB_HOME: home, COCUT_STUDIO_CACHE: join(home, 'cache') },
    })
  )
  const call = async (name, args) => {
    const res = await client.callTool({ name: 'cocut_lab_' + name, arguments: args })
    assert.ok(!res.isError, res.content[0].text)
    return res.structuredContent || JSON.parse(res.content[0].text)
  }
  const path = join(home, 'render.mp4')
  await encode(['-f', 'lavfi', '-i', 'color=black:s=160x96:r=12:d=2', '-c:v', 'libx264', path])
  const blender = { path: join(home, 'hero.blend'), fps: 12, frameStart: 41, shot: 'Cube' }
  // Only the file identity matters. No Blender installation or script execution.
  await writeFile(blender.path, 'scene A')
  const sidecar = (id) => join(home, 'video-results', id, '.cocut', id, 'video-result.json')
  return { call, client, path, blender, sidecar }
}

test('same-path Blender replacement preserves frame references and withholds the new source', async (t) => {
  const { call, client, path, blender, sidecar } = await fixture(t)
  const opened = await call('video', { path, blender })
  const { project } = opened
  assert.equal(opened.blenderStatus, 'online')
  const record = await readFile(sidecar(project), 'utf8')
  const { blenderIdentity } = JSON.parse(record)
  assert.ok(blenderIdentity)
  const state = await client.readResource({ uri: 'cocut-lab://editor/video/' + project + '/studio/state' })
  const { selectionId } = await call('editor', {
    route: 'studio-focus',
    body: { project, revision: 1, picks: { s0: null } },
  })
  const selected = () => call('selection', { project, selectionId })
  const first = await selected()
  assert.equal(first.videoResult.blender.path, blender.path)
  assert.equal(first.videoResult.blenderStatus, 'online')
  for (const response of [opened, state, first]) {
    assert.ok(!JSON.stringify(response).includes(blenderIdentity))
    assert.ok(!JSON.stringify(response).includes('blenderIdentity'))
  }

  await writeFile(blender.path + '.new', 'scene B')
  await rename(blender.path + '.new', blender.path)
  for (const args of [{ project }, { path, blender }]) {
    const reopened = await call('video', args)
    assert.equal(reopened.project, project)
    assert.equal(reopened.blenderStatus, 'changed')
    assert.equal(reopened.sourceStatus, 'online')
    assert.equal(reopened.version, 1)
  }
  const after = await selected()
  assert.equal(after.videoResult.blenderStatus, 'changed')
  assert.equal(after.videoResult.blender.path, undefined)
  assert.equal(after.videoResult.blender.shot, 'Cube')
  const mapping = after.items[0].videoResult.blender
  assert.deepEqual([mapping.start, mapping.endExclusive], [41, 65])
  assert.deepEqual(after.items, first.items)
  assert.equal(await readFile(sidecar(project), 'utf8'), record)
  await rm(blender.path)
  const missing = await selected()
  assert.equal(missing.videoResult.blenderStatus, 'offline')
  assert.equal(missing.videoResult.blender.path, undefined)
})

test('late Blender links pin their initial source, while legacy mappings remain readable', async (t) => {
  const { call, path, blender, sidecar } = await fixture(t)
  const { project } = await call('video', { path })
  const linked = await call('video', { path, blender })
  assert.equal(linked.blenderStatus, 'online')
  const file = sidecar(project)
  const { blenderIdentity, ...legacy } = JSON.parse(await readFile(file, 'utf8'))
  assert.ok(blenderIdentity)
  await writeFile(blender.path, 'scene C with edits')
  assert.equal((await call('video', { project })).blenderStatus, 'changed')
  await writeFile(file, JSON.stringify(legacy))
  assert.equal((await call('video', { path, blender })).blenderStatus, 'online')
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), legacy)
})
