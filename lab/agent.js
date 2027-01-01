// Local harness bridge. JSON comes from stdin, never interpreted as shell or code.
import { randomUUID } from 'node:crypto'
import { readFileSync, copyFileSync } from 'node:fs'
import { basename, join, extname } from 'node:path'
const [command = 'selection', path, type, source] = process.argv.slice(2)
import { request, root } from './bridge.js'
if (command === 'studio-scene' || command === 'studio-controls') {
  const run =
    command === 'studio-scene'
      ? (await import('./scene-store.js')).sceneFromAgent
      : (await import('./control-store.js')).controlsFromAgent
  console.log(JSON.stringify(await run(JSON.parse(readFileSync(0, 'utf8'))), null, 2))
} else if (command === 'studio-export') {
  const { startExport } = await import('./export.js')
  console.log(JSON.stringify(await startExport(JSON.parse(readFileSync(0, 'utf8')))))
} else if (command === 'studio-progress') {
  const { reportActivity } = await import('./activity.js')
  console.log(JSON.stringify(await reportActivity(JSON.parse(readFileSync(0, 'utf8')))))
} else if (['studio-edit', 'studio-undo', 'studio-redo', 'studio-status'].includes(command)) {
  const { studioProgress } = await import('./export.js')
  const { commitStudio } = await import('./writeback.js')
  const data =
    command === 'studio-status'
      ? await studioProgress(path)
      : await commitStudio(JSON.parse(readFileSync(0, 'utf8')), command.slice(7))
  console.log(JSON.stringify(data, null, 2))
} else if (command === 'studio-selection' || command === 'studio-state') {
  const { studio, studioSelection } = await import('./studio.js')
  const data = command === 'studio-state' ? (await studio()).p : await studioSelection(path)
  if (command === 'studio-state') for (const a of data.assets) delete a.wave
  if (path && path !== data.selectionId) throw Error('选区对应的片段已不存在，请重新选择')
  console.log(JSON.stringify(data, null, 2))
  process.exitCode = 0
} else {
  if (!['selection', 'state', 'action', 'upload'].includes(command))
    throw Error('selection | state | action < request.json | upload <file> [type]')
  const body =
    command === 'action' ? readFileSync(0) : command === 'upload' ? readFileSync(path) : undefined
  let code = ''
  if (command === 'upload' && source) {
    const ext = extname(source)
    if (!/^\.(mjs|js|jsx|tsx|py|json|html|svg)$/.test(ext)) throw Error('请提供受支持的源文件')
    code = randomUUID() + ext
    copyFileSync(source, join(root, 'media', code))
  }
  const query =
    command === 'upload' ? '?' + new URLSearchParams({ name: basename(path), type: type || '', code }) : ''
  const value = await request(command + query, body)
  if (command === 'state') for (const m of value.p.assets) delete m.wave
  console.log(JSON.stringify(value, null, 2))
}
