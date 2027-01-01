// The hand-over point between the editor and the prompt hooks of each agent.
// A hook reads one small file. It never starts CoCut, opens a socket or sees
// media, captions, file names or source paths.
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

const folder = (home) => join(home, 'attach')
const read = async (path) => {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (e) {
    if (e.code === 'ENOENT' || e instanceof SyntaxError) return
    throw e
  }
}
async function write(path, value) {
  const tmp = path + '.' + randomUUID()
  await writeFile(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
  await rename(tmp, path)
}

// Text typed by the user, or found in footage, must not enter hook context.
// Hooks can outrank ordinary tool data. Only coordinates are published.
export function referencePointer(s) {
  const { project, version, selectionId, updated, rate } = s
  const span = (t) => ({ start: t.start, endExclusive: t.endExclusive, time: t.time })
  return {
    project,
    version,
    selectionId,
    updated,
    rate,
    ...(s.asset
      ? { asset: { id: s.asset.id, from: s.asset.from, frames: s.asset.frames } }
      : s.frame
        ? { frame: { at: s.frame.at, time: s.frame.time, region: s.frame.region } }
        : {
            items: s.items
              .slice(0, 24)
              .map((i) => ({ clip: i.clip, track: i.trackId, ...span(i.timeline) })),
            count: s.items.length,
          }),
  }
}

export async function publishReference(home, s) {
  const dir = folder(home)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await write(join(dir, 'current.json'), s ? referencePointer(s) : {})
}

// The person has just picked something else and it is not saved yet. What
// was published before no longer describes what they see, so withdraw it.
const unsettled = 60000
export async function markPending(home) {
  const dir = folder(home)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await write(join(dir, 'current.json'), { pending: Date.now() })
}
const isPending = (current) =>
  Number.isFinite(current?.pending) && Math.abs(Date.now() - current.pending) < unsettled
// Wait, for a short while, until the pick the person just made is published.
export async function settled(home, ms = 15000) {
  const file = join(folder(home), 'current.json')
  for (const until = Date.now() + ms; ;) {
    if (!isPending(await read(file))) return true
    if (Date.now() >= until) return false
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
}

// The latest pick made in any open editor. "What I selected" means that one,
// whichever project the tool call would otherwise fall back to.
export async function latestReference(home) {
  const current = await read(join(folder(home), 'current.json'))
  if (typeof current?.project !== 'string' || typeof current.selectionId !== 'string') return
  return { project: current.project, selectionId: current.selectionId }
}

const label = (v) => typeof v === 'string' && v.length > 0 && v.length <= 40

// A native panel says what its host offered and whether a pick was accepted.
// Keep short strings and numbers only. Nothing here comes from a project.
const word = (v) => (typeof v === 'string' ? v.replace(/[^\x20-\x7e]/g, '?').slice(0, 200) : undefined)
const words = (v) => (Array.isArray(v) ? v.slice(0, 16).map(word).filter(Boolean) : undefined)
const size = (v) => (Number.isFinite(v) ? Math.round(v) : undefined)
export async function recordPanel(home, body = {}) {
  const dir = folder(home)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const file = join(dir, 'panel.json')
  const row = {
    at: Date.now(),
    event: word(body.event),
    ok: typeof body.ok === 'boolean' ? body.ok : undefined,
    empty: body.empty === true || undefined,
    message: word(body.message),
    host: body.host && { name: word(body.host.name), version: word(body.host.version) },
    capabilities: words(body.capabilities),
    extensions: words(body.extensions),
    context: words(body.context),
    displayMode: word(body.displayMode),
    modes: words(body.modes),
    container:
      body.container &&
      Object.fromEntries(
        ['width', 'height', 'maxWidth', 'maxHeight'].flatMap((k) =>
          size(body.container[k]) === undefined ? [] : [[k, size(body.container[k])]]
        )
      ),
    viewport: Array.isArray(body.viewport) ? body.viewport.slice(0, 2).map(size) : undefined,
  }
  const rows = (await read(file)) ?? []
  await write(file, [...(Array.isArray(rows) ? rows : []), row].slice(-24))
  return {}
}
export async function registerAgents(home, agents) {
  const dir = folder(home)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const rows = new Map(((await read(join(dir, 'agents.json'))) ?? []).map((a) => [a.id, a]))
  for (const { id, name, attach } of agents) rows.set(id, { id, name, attach: !!attach })
  await write(join(dir, 'agents.json'), [...rows.values()])
}
export async function setAttach(home, enabled) {
  const dir = folder(home)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await write(join(dir, 'settings.json'), { enabled: !!enabled })
}

// What the editor shows next to a selection. "delivered" is written by the
// hook itself, so the tray never claims an agent has seen a pending pick.
export async function attachStatus(home) {
  const dir = folder(home)
  const [agents, settings, current] = await Promise.all(
    ['agents.json', 'settings.json', 'current.json'].map((n) => read(join(dir, n)))
  )
  const names = await readdir(join(dir, 'sent')).catch(() => [])
  const rows = (await Promise.all(names.map((n) => read(join(dir, 'sent', n))))).filter(Boolean)
  const stale = names.length > 64 ? rows.filter((r) => Date.now() - r.at > 86400000) : []
  await Promise.all(stale.map((r) => rm(join(dir, 'sent', r.key + '.json'), { force: true })))
  return {
    enabled: settings?.enabled !== false,
    agents: Array.isArray(agents) ? agents.filter((a) => label(a?.name)) : [],
    selectionId: current?.selectionId,
    delivered: rows
      .filter((r) => r.selectionId === current?.selectionId && label(r.agent))
      .sort((a, b) => b.at - a.at)
      .map(({ agent, at }) => ({ agent, at })),
  }
}
