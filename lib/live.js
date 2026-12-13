import { randomUUID } from 'node:crypto'
import { currentReferences } from './draft.js'
import { focusedSelection, referenceKey } from '../public/references.js'

// Only the tab owning this group can run a preview. MCP and WebMCP use
// the same page-local edit history, including any unsaved manual edits.
export function liveEditor(onDisconnect) {
  const clients = new Map(),
    pairs = new WeakMap(),
    pending = new Map()
  function attach(id, stream) {
    if (!id) return
    clients.set(id, stream)
    stream.once('close', () => {
      if (clients.get(id) === stream) {
        clients.delete(id)
        onDisconnect?.(id)
      }
      for (const task of pending.values())
        if (task.stream === stream)
          task.finish(null, 'Editor disconnected. Check the draft before retrying.')
    })
  }
  function active(job) {
    const c = job?.chatContext
    return ['ready', 'review'].includes(job?.status) &&
      c?.selectionId &&
      c.refs.length &&
      currentReferences(job).length === c.refs.length &&
      clients.has(c.client)
      ? c
      : null
  }
  function current(job) {
    const c = active(job)
    return {
      project: job?.id,
      selectionId: c?.selectionId,
      live: !!c,
      references: !job || (job.chatContext?.client && !c) ? [] : currentReferences(job),
    }
  }
  function ask(job, selectionId, edit) {
    const c = active(job)
    if (!c || c.selectionId !== selectionId)
      throw Error('Selection changed or editor disconnected. Read swarm_selection again.')
    if (pending.size >= 32) throw Error('Editor busy')
    const stream = clients.get(c.client),
      request = randomUUID()
    const until = Date.now() + (edit ? 10000 : 3500)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => finish(null, 'Editor timeout. Check the current draft before retrying.'),
        until - Date.now()
      )
      function finish(result, error) {
        clearTimeout(timer)
        pending.delete(request)
        if (error) return reject(Error(error))
        if (!edit && (active(job)?.selectionId !== selectionId || result?.selectionId !== selectionId))
          return reject(Error('Selection changed. Read swarm_selection again.'))
        resolve(result)
      }
      pending.set(request, { job, stream, finish, selectionId, until, editing: !!edit })
      stream.write(
        'data: ' +
          JSON.stringify({ type: 'editor', id: job.id, event: { request, selectionId, edit, until } }) +
          '\n\n'
      )
    })
  }
  function reply(job, { request, client, result, error }) {
    const task = pending.get(request)
    if (!task || task.job !== job || clients.get(client) !== task.stream)
      throw Error('Expired editor request')
    task.finish(result, typeof error === 'string' ? error.slice(0, 400) : null)
  }
  function valid(job, request) {
    const task = pending.get(request),
      owner = active(job)
    return (
      !!task?.editing &&
      task.job === job &&
      task.until > Date.now() &&
      task.selectionId === owner?.selectionId &&
      clients.get(owner.client) === task.stream
    )
  }
  // A thread tab can follow the exact browser session that was selected
  // when opened. Keep the browser as the owner of its edits and undo stack.
  // These events must never go through the project-wide SSE broadcast.
  function pair(job, panel, selectionId) {
    const source = active(job)
    const target = clients.get(panel)
    if (
      !target ||
      source?.selectionId !== selectionId ||
      source.embedded ||
      source.client === panel ||
      source.refs.some((r) => r.unsaved)
    )
      throw Error('网页选区已变化，请在本窗口重新选择')
    const sourceId = source.client
    const browser = clients.get(sourceId)
    pairs.get(job)?.stop()
    const write = (stream, type, event) => {
      if (!stream.destroyed && !stream.writableEnded)
        stream.write('data: ' + JSON.stringify({ id: job.id, type, event }) + '\n\n')
    }
    function stop() {
      if (pairs.get(job)?.stop !== stop) return
      pairs.delete(job)
      browser.off('close', stop)
      target.off('close', stop)
      write(target, 'mirror', { ended: true })
      write(browser, 'mirror-ack', {})
    }
    function publish() {
      const owner = job.chatContext?.client
      if (clients.get(panel) !== target || clients.get(sourceId) !== browser) return stop()
      if (owner === panel) return
      if (owner !== sourceId) return stop()
      const now = active(job)
      write(
        target,
        'mirror',
        now ? { selectionId: now.selectionId, refs: now.refs, images: now.images } : {}
      )
    }
    function acknowledge(id, count, presentation) {
      const now = active(job)
      if (now?.client === sourceId && now.selectionId === id && now.refs.length === count)
        write(browser, 'mirror-ack', { selectionId: id, presentation })
    }
    function restrict(id, keys) {
      const now = active(job)
      if (
        now?.client !== sourceId ||
        now.selectionId !== id ||
        keys.length >= now.refs.length ||
        new Set(keys).size !== keys.length ||
        keys.some((k) => !now.refs.some((r) => referenceKey(r) === k))
      )
        throw Error('选区已更新')
      write(browser, 'restrict', { selectionId: id, keys })
    }
    pairs.set(job, { panel, publish, stop, acknowledge, restrict })
    browser.once('close', stop)
    target.once('close', stop)
    publish()
  }
  function restrict(job, panel, id, keys) {
    const link = pairs.get(job)
    if (!link || link.panel !== panel) throw Error('请重新打开可剪')
    link.restrict(id, keys)
  }
  function acknowledge(job, panel, id, count, presentation) {
    const link = pairs.get(job)
    if (link && link.panel === panel) link.acknowledge(id, count, presentation)
  }
  function release(job, previous) {
    pairs.get(job)?.publish()
    if (!previous?.client || previous.client === job.chatContext?.client) return
    const stream = clients.get(previous.client)
    if (stream)
      stream.write(
        'data: ' +
          JSON.stringify({ id: job.id, type: 'released', event: { selectionId: previous.selectionId } }) +
          '\n\n'
      )
  }
  // A tab can change projects without closing its event stream. A late
  // cleanup must never remove a more recent selection, even in the same tab.
  function forget(job, client, selectionId) {
    const previous = job.chatContext
    if (!previous?.images?.length || previous.client !== client || previous.selectionId !== selectionId)
      return false
    job.chatContext = { client, refs: [], updated: Date.now() }
    pairs.get(job)?.stop()
    return true
  }
  function selected(job) {
    if (!job.chatContext?.client) return job.library.context()
    const { references } = current(job)
    return focusedSelection(references, job.library.selection) ? job.library.context() : null
  }
  return {
    attach,
    connected: (id) => clients.has(id),
    active,
    ask,
    reply,
    current,
    valid,
    release,
    forget,
    selected,
    pair,
    restrict,
    acknowledge,
  }
}
