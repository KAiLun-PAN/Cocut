import { randomUUID } from 'node:crypto'
import { currentReferences } from './draft.js'
import { focusedSelection } from '../public/references.js'

// Only the tab owning this group can run a preview. MCP and WebMCP use
// the same page-local edit history, including any unsaved manual edits.
export function liveEditor() {
  const clients = new Map(),
    pending = new Map()
  function attach(id, stream) {
    if (!id) return
    clients.set(id, stream)
    stream.once('close', () => {
      if (clients.get(id) === stream) clients.delete(id)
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
  function release(job, previous) {
    if (!previous?.client || previous.client === job.chatContext?.client) return
    const stream = clients.get(previous.client)
    if (stream)
      stream.write(
        'data: ' +
          JSON.stringify({ id: job.id, type: 'released', event: { selectionId: previous.selectionId } }) +
          '\n\n'
      )
  }
  function selected(job) {
    if (!job.chatContext?.client) return job.library.context()
    const { references } = current(job)
    return focusedSelection(references, job.library.selection) ? job.library.context() : null
  }
  return { attach, active, ask, reply, current, valid, release, selected }
}
