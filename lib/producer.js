import { join, resolve } from 'node:path'
import { readJSON, assetCommand } from './library.js'
import { z } from 'zod'
import { focusedSelection } from '../public/references.js'

import { readSelection, selectionHook, workspaceHook } from './selection-hook.mjs'
export { selectionHook }
export async function producer(command, action, v) {
  const root = resolve(v.out || '.cocut')
  if (command === 'hook') {
    try {
      if (v.workspace) return workspaceHook({ directory: root, workspace: resolve(v.workspace) })
      return selectionHook(await readSelection(root))
    } catch {
      return {}
    }
  }
  if (command === 'selected') {
    const latest = await readSelection(root).catch(() => ({ live: false, references: [] }))
    if (!latest.live) return { ...latest, selected: null }
    const last = await readJSON(join(root, 'selection.json')).catch(() => ({}))
    const picked = latest.project === last.project && focusedSelection(latest.references, last.selected)
    return { ...latest, selected: picked || null }
  }
  const { url, key } = await readJSON(join(root, 'studio.json')).catch(() => {
    throw Error('Start cocut studio in the same project or specify --out')
  })
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/[a-f0-9]{36}\/$/.test(url) || !/^[a-f0-9]{64}$/.test(key))
    throw Error('Invalid local studio record')
  const path = new URL('bridge', url)
  if (v.project) path.searchParams.set('id', z.string().uuid().parse(v.project))
  const request =
    action === 'place'
      ? { ...(await readJSON(v.file)), action }
      : action === 'timeline'
        ? { action }
        : assetCommand.parse({
            action,
            asset: v.asset,
            name: v.name,
            code: v.code,
            file: v.file,
            message: v.message,
            progress: v.progress != null ? Number(v.progress) : undefined,
            generation: v.generation ? Number(v.generation) : undefined,
            watch: !v['no-watch'],
          })
  const response = await fetch(path, {
    method: 'POST',
    redirect: 'error',
    headers: { 'X-Cocut': '1', 'X-Cocut-Producer': key },
    body: JSON.stringify(request),
    signal: AbortSignal.timeout(90000),
  })
  const result = await response.json()
  if (!response.ok) throw Error(result.error || 'Studio rejected material')
  return result
}
