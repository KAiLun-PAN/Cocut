// A worker owns an immutable edit + pinned source revisions. Publishing its
// movie never writes the project head, even if the editor has moved on.
import { Worker, isMainThread, workerData } from 'node:worker_threads'
import { randomUUID } from 'node:crypto'
import { join, dirname } from 'node:path'
import { readFile, mkdir, mkdtemp, rm, link, lstat } from 'node:fs/promises'
import { rememberExport } from './video-result.js'
import { render } from '../lib/render.js'
import { studio, save } from './studio.js'
import { studioStatus, versionSchema } from './writeback.js'
import { deliver, deliveryOptions, summary } from './deliver.js'
import { deliveryFormats } from './web/core.js'

export const exportSchema = versionSchema.extend(deliveryOptions).strict()

const statusFile = (dir) => join(dir, 'export.json')
const read = async (path) => JSON.parse(await readFile(path, 'utf8'))
// One status file shows one job. A second format of the same cut must not
// make the first one unfindable, so finished exports are also listed.
const historyFile = (dir) => join(dir, 'exports.json')
const finished = (dir) => read(historyFile(dir)).catch(() => [])
async function remember(dir, { id, version, ext, delivery }) {
  const list = (await finished(dir)).filter((item) => item.id !== id)
  await save(historyFile(dir), [{ id, version, ext, delivery, at: Date.now() }, ...list].slice(0, 8))
}
function output(ctx, job) {
  const ext = job.ext ?? 'mp4'
  if (
    !Number.isSafeInteger(job.version) ||
    !/^[a-f0-9-]{36}$/.test(job.id) ||
    !Object.values(deliveryFormats).some((kind) => kind.ext === ext)
  )
    throw Error('导出记录无效')
  return join(
    dirname(dirname(ctx.dir)),
    'CoCut 导出',
    'CoCut-' + ctx.p.id.slice(0, 8) + '-v' + job.version + '-' + job.id.slice(0, 8) + '.' + ext
  )
}
async function running(dir) {
  try {
    const job = await read(statusFile(dir))
    if (job.status === 'exporting') {
      try {
        process.kill(job.pid, 0)
      } catch (e) {
        if (e.code === 'ESRCH') return { ...job, status: 'error', error: '上次导出已中断' }
      }
    }
    return job
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
}
export async function studioProgress(project, snapshot) {
  const ctx = snapshot ?? (await studio())
  const [state, job] = await Promise.all([studioStatus(project || ctx.p.id, ctx), running(ctx.dir)])
  if (ctx.p.version === state.version && ctx.p.assets.some((a) => a.id === 'score' && a.wave))
    state.scoreReady = true
  if (job) {
    const { pid, ...info } = job
    state.export = info
    if (job.status === 'complete') info.path = output(ctx, job)
  }
  const earlier = (await finished(ctx.dir))
    .filter((item) => item.id !== job?.id)
    .map((item) => ({ ...item, status: 'complete', path: output(ctx, item) }))
  if (earlier.length) state.exports = earlier
  return state
}
export async function download(ctx, id) {
  const job = await running(ctx.dir)
  if (job?.status !== 'complete' || job.id !== id) throw Error('导出文件不可用')
  const path = output(ctx, job)
  if (!(await lstat(dirname(path))).isDirectory() || !(await lstat(path)).isFile())
    throw Error('导出文件不可用')
  return path
}
export async function startExport(input) {
  const { project, version, ...delivery } = exportSchema.parse(input)
  const ctx = await studio()
  const { dir, p, files, edit, analysis, library } = ctx
  if (p.id !== project || p.version !== version) throw Error('工程版本已变化，请刷新后导出')
  const options = await read(join(dir, 'v' + version, 'options.json'))
  // Freeze the monitor's clip IDs and timings, including synthetic titles and
  // audio anchors. The worker must never resolve these against a later edit.
  if (edit.liteScene)
    options.sceneClips = p.clips.map(({ id, track, at, frames, opacity }) => ({
      id,
      track,
      at,
      frames,
      opacity,
    }))
  const sources = p.assets
    .filter((a) => a.studioId)
    .map((a) => {
      const item = library.items.find((m) => m.id === a.studioId)
      const rev =
        item.revision === a.revision ? item : item.revisions.find((m) => m.revision === a.revision)
      return { ...rev, id: a.studioId, name: a.name, path: files.get(a.file).src }
    })
  const path = files.get(p.assets.find((a) => a.id === 'main').file).src
  const original = await lstat(path)
  if (
    !original.isFile() ||
    original.size !== ctx.project.size ||
    (ctx.project.mtime != null && ctx.project.mtime !== original.mtimeMs)
  )
    throw Error('原片已变化，请先核对工程')
  const job = {
    id: randomUUID(),
    version,
    status: 'exporting',
    progress: 0,
    pid: process.pid,
    ext: deliveryFormats[delivery.format ?? 'mp4'].ext,
  }
  const dest = output(ctx, job)
  await mkdir(dirname(dest), { recursive: true })
  if (!(await lstat(dirname(dest))).isDirectory()) throw Error('导出目录无效')
  // Claim the job before the worker starts. Contenders see either a complete
  // previous status or the new one, never a half-written status file.
  const lock = join(dir, '.export-lock')
  try {
    await mkdir(lock)
  } catch (e) {
    if (e.code === 'EEXIST') throw Error('正在启动导出')
    throw e
  }
  try {
    if ((await running(dir))?.status === 'exporting') throw Error('已有导出任务')
    const latest = await studio()
    if (latest.dir !== dir || latest.p.version !== version) throw Error('工程版本已变化，请刷新后导出')
    await save(statusFile(dir), job)
  } finally {
    await rm(lock, { recursive: true, force: true })
  }
  let writes = Promise.resolve()
  const update = (change) => {
    Object.assign(job, change)
    const snapshot = { ...job }
    writes = writes
      .catch(() => {})
      .then(() => save(statusFile(dir), snapshot))
      .then(() => snapshot.status === 'complete' && remember(dir, snapshot))
    writes.catch((e) => console.error('导出状态写入失败', e.message))
  }
  const error = (e) => update({ status: 'error', error: e.message })
  try {
    const worker = new Worker(new URL(import.meta.url), {
      execArgv: [],
      workerData: {
        job: 'cocut-export',
        project,
        version,
        dir,
        path,
        analysis,
        edit,
        options,
        sources,
        dest,
        delivery,
      },
    })
    worker.on('message', update)
    worker.once('error', error)
    worker.once('exit', () => {
      if (job.status === 'exporting') error(Error('导出意外中断'))
    })
  } catch (e) {
    error(e)
    throw e
  }
  return { id: job.id, version, status: job.status, progress: 0 }
}

if (!isMainThread && workerData?.job === 'cocut-export') {
  const { parentPort } = await import('node:worker_threads')
  const { dir, path, analysis, edit, options, sources, dest, delivery } = workerData
  // The master render comes first. Another format or a size limit adds a
  // second stage, so the bar is shared between the two.
  const staged = Object.keys(delivery).length > 0
  let made
  const tmp = await mkdtemp(join(dir, '.export-'))
  try {
    const library = {
      get(id, revision) {
        const item = sources.find((a) => a.id === id && (revision == null || a.revision === revision))
        if (!item) throw Error('缺少导出所需的素材版本')
        return item
      },
    }
    const emit = (_role, action, _at, _label, data) => {
      if (action === 'render' && data?.totalFrames)
        parentPort.postMessage({
          progress: Math.min(99, Math.floor((data.frame * (staged ? 50 : 100)) / data.totalFrames)),
        })
    }
    const signal = new AbortController().signal
    await render(path, analysis, edit, tmp, emit, signal, options, library)
    made = await deliver(join(tmp, 'cut.mp4'), tmp, delivery, {
      signal,
      progress: (done) => parentPort.postMessage({ progress: Math.min(99, 50 + Math.floor(done * 49)) }),
    })
    await link(made.file, dest)
  } finally {
    await rm(tmp, { force: true, recursive: true })
  }
  // Unlinking the staging hard link changes ctime. Record identity afterwards.
  // Only a movie can be opened again as this project.
  if (deliveryFormats[made.plan.format].video && made.plan.format !== 'gif')
    await rememberExport(dest, workerData.project, workerData.version, dir).catch((e) =>
      console.error('无法保存导出关联', e.message)
    )
  parentPort.postMessage({ status: 'complete', progress: 100, delivery: summary(made, delivery) })
}
