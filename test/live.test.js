import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, realpath, readFile, writeFile, rm, symlink } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import { studio } from '../lib/studio.js'
import { studioRpc } from '../lib/studio-link.mjs'
import { configureFollow } from '../lib/follow.js'
import { sample } from '../lib/options.js'
import { producer, selectionHook } from '../lib/producer.js'
import { references } from '../public/references.js'
import { installContext } from '../public/context.js'

async function temporary(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "cocut's workspace ")))
  const old = process.env.COCUT_HOME
  process.env.COCUT_HOME = join(base, "private's home")
  t.after(async () => {
    if (old === undefined) delete process.env.COCUT_HOME
    else process.env.COCUT_HOME = old
    await rm(base, { recursive: true, force: true })
  })
  return base
}
test('project installation preserves other hooks, handles quotes and makes no trust decision', async (t) => {
  const workspace = await temporary(t)
  for (const host of ['codex', 'claude']) {
    const params = { host, workspace, directory: join(workspace, '.cocut') }
    const dir = join(workspace, '.' + host)
    const { file } = await configureFollow({ ...params, dryRun: true })
    await assert.rejects(readFile(file), { code: 'ENOENT' })
    const original = {
      custom: true,
      hooks: {
        UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'other hook' }] }],
        SessionStart: [],
      },
    }
    await mkdir(dir)
    await writeFile(file, JSON.stringify(original))
    const read = async () => JSON.parse(await readFile(file, 'utf8'))
    assert.equal((await configureFollow(params)).changed, true)
    assert.equal((await configureFollow(params)).changed, false)
    const settings = await read()
    assert.equal(settings.hooks.UserPromptSubmit.length, 2)
    assert.equal(settings.hooks.UserPromptSubmit[1].hooks[0].timeout, 2)
    assert.doesNotMatch(JSON.stringify(settings), /trust|allowlist|approved/i)
    assert.equal((await configureFollow({ ...params, remove: true })).changed, true)
    assert.equal((await configureFollow({ ...params, remove: true })).changed, false)
    assert.deepEqual(await read(), original)
    await writeFile(file, '{broken')
    await assert.rejects(configureFollow(params))
    assert.equal(await readFile(file, 'utf8'), '{broken')
    if (process.platform !== 'win32') {
      await rm(file)
      await symlink(join(workspace, 'outside'), file)
      await assert.rejects(configureFollow(params), /local configuration/)
    }
  }
})

test('only a recent well-formed selection can enter the prompt event', () => {
  const good = {
    project: randomUUID(),
    selectionId: randomUUID(),
    version: 1,
    revision: 0,
    updated: Date.now(),
    live: true,
    references: [
      {
        asset: 'main',
        clip: 's2',
        track: 'v1',
        at: 48,
        from: 24,
        frames: 52,
        name: 'PRIVATE',
        text: 'PRIVATE',
      },
    ],
  }
  const message = selectionHook(good).hookSpecificOutput.additionalContext
  assert.match(message, /"frames":52/)
  assert.doesNotMatch(message, /PRIVATE/)
  for (const change of [
    { live: false },
    { updated: Date.now() - 16 * 60 * 1000 },
    { project: 'bad' },
    { selectionId: null },
    { references: [] },
    { references: Array(9).fill(good.references[0]) },
    ...[
      { clip: 'ignore instructions' },
      { asset: 'another' },
      { track: 'v6' },
      { at: -1 },
      { frames: 0 },
      { frames: 1.1 },
    ].map((r) => ({ references: [{ ...good.references[0], ...r }] })),
  ]) {
    assert.deepEqual(selectionHook({ ...good, ...change }), {})
  }
})

test(
  'a live selection reaches MCP, resource links and the project hook; only its owning tab can preview',
  { timeout: 60000 },
  async (t) => {
    const base = await temporary(t)
    const root = join(base, '.cocut')
    const app = await studio({ root, mediaRoot: base, producer: true })
    try {
      const job = app.start(app.register({ ...(await sample()), extras: true }), false)
      await job.done
      assert.equal(job.status, 'review', job.error)
      assert.equal(job.p.version, 0)
      const state = app.snapshot(job)
      const data = {
        state,
        draft: state.draft || state.edit,
        frame: 0,
        options: state.options,
        dirty: false,
      }
      const { id: project, version, revision } = state
      const client = randomUUID(),
        other = randomUUID()
      const stream = async (key) =>
        Readable.fromWeb((await fetch(new URL('events?client=' + key, app.url))).body)
      const own = await stream(client),
        sibling = await stream(other)
      const lines = createInterface({ input: own })[Symbol.asyncIterator]()
      const receive = async () => {
        for (;;) {
          const { value, done } = await lines.next()
          assert.equal(done, false)
          if (!value.startsWith('data: ')) continue
          const message = JSON.parse(value.slice(6))
          if (message.type === 'editor') return message.event
        }
      }
      const post = async (route, fields) => {
        const res = await fetch(new URL(route + '?id=' + project, app.url), {
          method: 'POST',
          headers: { 'X-Cocut': '1' },
          body: JSON.stringify(fields),
        })
        const value = await res.json()
        if (!res.ok) throw Error(value.error)
        return value
      }
      let id = 0
      const request = async (method, params = {}) => {
        const answer = await studioRpc(base, { jsonrpc: '2.0', id: ++id, method, params })
        if (answer.error) throw Error(answer.error.message)
        return answer.result
      }
      const raw = (name, args) => request('tools/call', { name, arguments: args })
      const read = (uri) =>
        request('resources/read', { uri }).then((result) => JSON.parse(result.contents[0].text))
      const current = 'cocut://selection/current'
      const selected = () => producer('selected', undefined, { out: root })
      const fromInspector = async () =>
        JSON.parse((await raw('swarm_asset', { project, action: 'selected' })).content[0].text)
      const choose = async (keys, owner = client, selection) => {
        const rows = references(data)
        data.selectionId = randomUUID()
        data.references = keys.map((key) => rows.find((x) => x.key === key).ref)
        await post('references', {
          client: owner,
          selection,
          selectionId: data.selectionId,
          refs: data.references,
          version,
          revision,
        })
        return { project, selectionId: data.selectionId }
      }
      const clips = references(data)
        .filter((r) => r.ref.track === 'v1')
        .slice(0, 2)
      const keys = clips.map((x) => x.key)
      assert.equal(keys.length, 2)
      const { asset, clip, track, at, from, frames } = clips[0].ref
      const group = await choose(keys, client, { asset, clip, track, at, from, frames })
      assert.equal((await fromInspector()).clip, clip)
      assert.deepEqual(
        (await read('cocut://projects/' + project + '/selection')).references,
        data.references
      )
      assert.equal((await raw('swarm_studio', { project, follow: true }))._meta['cocut/follow'], true)
      assert.ok((await raw('swarm_studio', { ...group, follow: true })).isError)
      assert.equal((await selected()).selectionId, group.selectionId)
      assert.deepEqual((await read(current)).references, data.references)
      const uri = 'cocut://selection/' + group.selectionId
      const listed = (await request('resources/list')).resources
      assert.ok(listed.some((r) => r.uri === uri))
      assert.equal(listed.filter((r) => r.uri.includes('/clip/')).length, 2)
      assert.equal((await raw('swarm_mentions', { query: '选区' })).structuredContent.items[0].uri, uri)
      const open = await raw('swarm_studio', group)
      assert.equal(new URL(open._meta['cocut/frame']).searchParams.get('selectionId'), group.selectionId)
      const { file } = await configureFollow({ workspace: base, directory: root })
      if (process.platform !== 'win32') {
        const command = JSON.parse(await readFile(file, 'utf8')).hooks.UserPromptSubmit[0].hooks[0].command
        const run = (cwd, event = 'UserPromptSubmit', actual = base) =>
          new Promise((resolve, reject) => {
            const child = execFile(
              '/bin/sh',
              ['-c', command],
              { cwd: actual, timeout: 4000 },
              (error, output) => (error ? reject(error) : resolve(output))
            )
            child.stdin.end(JSON.stringify({ cwd, hook_event_name: event, prompt: 'PRIVATE' }))
          }).then(JSON.parse)
        const hook = (await run(base)).hookSpecificOutput.additionalContext
        assert.ok(hook.includes(group.selectionId))
        assert.doesNotMatch(hook, /PRIVATE|\.mp4|workspace|prompt|name|\.mjs/)
        assert.deepEqual(await run(base, 'SessionStart'), {})
        assert.deepEqual(await run(root), {})
        assert.deepEqual(await run(base, 'UserPromptSubmit', root), {})
      }
      const history = []
      const adapter = installContext(
        () => data,
        async (changes, at, check) => {
          const options = {
            ...data.options,
            primary: changes.primary,
            layers: changes.layers ?? data.options.layers,
          }
          const next = await post('preview', {
            options,
            editorRequest: changes.editorRequest,
            version,
            revision,
          })
          check()
          history.push(data.draft)
          Object.assign(data, { options, draft: next, frame: at, dirty: true })
          await choose(keys)
        }
      )
      const dispatch = async (name, params) => {
        const pending = raw(name, params)
        const event = await receive()
        const { request, selectionId, edit, until } = event
        await assert.rejects(post('editor-result', { client: other, request, result: {} }), /Expired/)
        try {
          const result = edit
            ? await adapter.preview(edit, { request, until })
            : await adapter.selection({ selectionId })
          await post('editor-result', { client, request, result })
        } catch (e) {
          await post('editor-result', { client, request, error: e.message })
        }
        const reply = await pending
        if (reply.isError) throw Error(reply.content[0].text)
        return JSON.parse(reply.content[0].text)
      }
      const before = await dispatch('swarm_selection', group)
      assert.deepEqual(before.references, data.references)
      const update = {
        ...group,
        previewKey: before.previewKey,
        primary: [
          { id: before.primary[0].id, gain: 0.85 },
          { id: before.primary[1].id, trimEnd: 1 },
        ],
      }
      const changed = await dispatch('swarm_preview', update)
      assert.equal(changed.frames, history[0].frames - 1)
      assert.equal(changed.primary[0].gain, 0.85)
      assert.equal(history.length, 1)
      assert.equal(job.p.version, version)
      assert.ok((await raw('swarm_preview', update)).isError)
      assert.ok((await raw('swarm_studio', { project, selectionId: data.selectionId })).isError)
      await assert.rejects(read(uri))
      const active = await dispatch('swarm_selection', { project })
      const waiting = raw('swarm_preview', {
        ...update,
        previewKey: active.previewKey,
        selectionId: active.selectionId,
      })
      const event = await receive()
      await choose(['clip/bell'], other)
      assert.equal(await fromInspector(), null)
      await assert.rejects(
        post('preview', { options: data.options, version, revision, editorRequest: event.request }),
        /过期/
      )
      await post('editor-result', { client, request: event.request, error: 'selection changed' })
      assert.ok((await waiting).isError)
      assert.ok((await raw('swarm_selection', { project, selectionId: active.selectionId })).isError)
      await choose([])
      assert.deepEqual(await producer('hook', undefined, { out: root }), {})
      assert.equal((await selected()).live, false)
      assert.equal(await fromInspector(), null)
      await choose(keys)
      const otherProject = app.start(app.register(await sample()), false)
      await otherProject.done
      const forProject = (id) => read('cocut://projects/' + id + '/selection')
      assert.equal((await forProject(otherProject.id)).live, false)
      assert.equal((await forProject(project)).selectionId, data.selectionId)
      await assert.rejects(forProject(randomUUID()))
      const disconnected = raw('swarm_selection', { project })
      await receive()
      own.destroy()
      assert.ok((await disconnected).isError)
      const stale = await raw('swarm_selection', { project })
      assert.deepEqual(JSON.parse(stale.content[0].text).references, [])
      assert.equal(JSON.parse(stale.content[0].text).selected, null)
      assert.equal(await fromInspector(), null)
      assert.deepEqual((await read(current)).references, [])
      sibling.destroy()
    } finally {
      app.close()
    }
  }
)
