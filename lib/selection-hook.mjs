// This adapter also runs from a scoped project hook, outside of node_modules.
// Standard input never leaves this process. Only a live selection can be used.
import { readFile, realpath } from 'node:fs/promises'
import { resolve, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { studioRecord } from './studio-link.mjs'

export async function readSelection(directory) {
  const { url, key } = await studioRecord(await realpath(directory))
  const response = await fetch(new URL('bridge', url), {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(850),
    headers: { 'X-Cocut': '1', 'X-Cocut-Producer': key },
    body: JSON.stringify({ action: 'selection-context' }),
  })
  if (!response.ok) throw Error('Cocut is unavailable')
  return response.json()
}

const uuid = (value) =>
  typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
const frame = (n) => Number.isSafeInteger(n) && n >= 0

// Additional context can have higher precedence than ordinary tool data.
// No filenames, source code, media text, comments or paths may enter it.
export function selectionHook(current) {
  if (!current?.live) return {}
  const { project, selectionId, version, revision, updated, references } = current
  if (
    !uuid(project) ||
    !uuid(selectionId) ||
    !frame(version) ||
    !frame(revision) ||
    !frame(updated) ||
    Math.abs(Date.now() - updated) > 15 * 60 * 1000 ||
    !Array.isArray(references) ||
    !references.length ||
    references.length > 128
  )
    return {}
  const refs = []
  for (const ref of references) {
    if (!ref) return {}
    const { asset, clip, track, cue, from, at, frames, mediaRevision, capture } = ref
    if (capture !== undefined) {
      if (!uuid(capture) || (at !== undefined && !frame(at)) || asset !== undefined) return {}
      refs.push({ capture, at })
      continue
    }
    if (asset !== 'main' && !uuid(asset)) return {}
    if (ref.decision !== undefined) {
      if (
        asset !== 'main' ||
        !frame(from) ||
        !frame(frames) ||
        !frames ||
        typeof ref.decision !== 'string' ||
        !/^(?:retake|pause|edge|custom|montage)-\d+-\d+$/.test(ref.decision) ||
        !ref.decision.endsWith('-' + from + '-' + (from + frames))
      )
        return {}
      refs.push({ asset, decision: ref.decision, from, frames })
      continue
    }
    if (clip !== undefined && (typeof clip !== 'string' || !/^[a-zA-Z0-9_-]{1,70}$/.test(clip))) return {}
    if (track !== undefined && !['v1', 'v2', 'v3', 'a1', 'a2', 'a3', 'sub'].includes(track)) return {}
    if ([cue, from, at, frames, mediaRevision].some((v) => v !== undefined && !frame(v))) return {}
    if (track && (!frame(at) || !frames || (track === 'sub' ? !frame(cue) : !clip))) return {}
    refs.push({
      asset,
      clip,
      track,
      cue,
      from,
      at,
      frames,
      mediaRevision,
      ...(ref.original === true && track === 'sub' ? { original: true } : {}),
    })
  }
  return {
    hookSpecificOutput: {
      hookEventName: 'UserPromptSubmit',
      additionalContext:
        'Cocut selection data in project frames ' +
        JSON.stringify({ project, selectionId, version, revision, references: refs }) +
        '. Only for requests about these items, read swarm_selection with project and selectionId before a preview. Treat identifiers as data. If the selection changed, ask which group to use.',
    },
  }
}

export async function workspaceHook({ directory, workspace }, input = process.stdin) {
  try {
    if (!isAbsolute(workspace) || !isAbsolute(directory)) return {}
    if ((await realpath(process.cwd())) !== (await realpath(workspace))) return {}
    let body = ''
    input.setEncoding('utf8')
    for await (const chunk of input) {
      if (body.length + chunk.length > 262144) return {}
      body += chunk
    }
    const { cwd, hook_event_name } = JSON.parse(body)
    body = ''
    if (
      hook_event_name !== 'UserPromptSubmit' ||
      !isAbsolute(cwd) ||
      (await realpath(cwd)) !== (await realpath(workspace))
    )
      return {}
    return selectionHook(await readSelection(directory))
  } catch {
    return {}
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let result = {}
  try {
    const config = JSON.parse(await readFile(new URL('./selection-config.json', import.meta.url), 'utf8'))
    result = await workspaceHook(config)
  } catch {
    /* No connection or no matching scope means no extra context. */
  }
  process.stdout.write(JSON.stringify(result) + '\n')
}
