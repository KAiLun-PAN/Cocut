import { createServer } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, stat, rm, readFile } from 'node:fs/promises'
import { createReadStream, createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { basename, join, resolve, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { z } from 'zod'
import { createProject, publish } from './project.js'
import { sample, editSchema, transcribe } from './options.js'
import { modelTeam, board, proposedOptions } from './team.js'
import { plan } from './edit.js'
const assets = fileURLToPath(new URL('../public/', import.meta.url))
const mime = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.js': 'text/javascript; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
  '.srt': 'application/x-subrip',
  '.xml': 'application/xml',
}
async function send(req, res, path, name) {
  const { size } = await stat(path)
  res.setHeader('Accept-Ranges', 'bytes')
  res.setHeader('Content-Type', mime[extname(path).toLowerCase()] || 'application/octet-stream')
  if (name) res.setHeader('Content-Disposition', 'attachment; filename="' + name + '"')
  let start = 0,
    end = size - 1
  if (req.headers.range) {
    const m = req.headers.range.match(/^bytes=(\d*)-(\d*)$/)
    if (m) {
      start = m[1] ? +m[1] : Math.max(0, size - Number(m[2]))
      if (m[1] && m[2]) end = Math.min(+m[2], end)
    }
    if (!m || (!m[1] && !m[2]) || start > end) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + size })
      return res.end()
    }
    res.statusCode = 206
    res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + size)
  }
  res.setHeader('Content-Length', end - start + 1)
  if (req.method === 'HEAD' || !size) return res.end()
  await pipeline(createReadStream(path, { start, end }), res)
}
async function body(req) {
  let s = ''
  req.setEncoding('utf8')
  for await (const chunk of req) {
    s += chunk
    if (s.length > 2500000) throw Error('Payload too large')
  }
  return JSON.parse(s)
}
const requestSchema = z
  .object({
    script: z.string().max(80000).optional(),
    subtitle: z.string().max(2000000).optional(),
    options: editSchema,
    asr: z.boolean().optional(),
  })
  .strict()
export async function studio({
  root,
  port = 0,
  allowAsr = false,
  initial,
  session = randomBytes(18).toString('hex'),
}) {
  root = resolve(root)
  if (!/^[a-f0-9]{36}$/.test(session)) throw Error('Invalid session')
  const prefix = '/' + session + '/'
  const jobs = new Map(),
    streams = new Set()
  let active, origin
  function register(source, id = randomUUID()) {
    const job = {
      id,
      dir: join(root, id),
      source,
      status: 'new',
      events: [],
      controller: new AbortController(),
    }
    jobs.set(id, job)
    return job
  }
  function notify(job, type, event) {
    for (const stream of streams)
      stream.write('data: ' + JSON.stringify({ id: job.id, type, event }) + '\n\n')
  }
  function snapshot(job) {
    if (!job) return {}
    const { id, source, status, events, error, p } = job
    const b = p ? board(job) : null
    let options = p?.options || source.options,
      draft,
      problem
    if (p)
      try {
        options = proposedOptions(job)
        if (!p.edit || b.revision) draft = plan(p.analysis, options)
      } catch (e) {
        problem = e.message
      }
    return {
      id,
      name: source.name || basename(source.path),
      demo: !!source.demo,
      report: job.report,
      status,
      events,
      error,
      allowAsr,
      analysis: p?.analysis,
      version: p?.version || 0,
      options,
      edit: p?.edit,
      draft,
      problem,
      revision: b?.revision || 0,
      pending: b ? [...b.patches.keys()] : [],
      published: p?.options,
    }
  }
  function execute(job, task) {
    if (job.status === 'working') throw Error('Project busy')
    active = job
    job.status = 'working'
    job.error = null
    notify(job, 'state')
    job.done = (async () => {
      try {
        await task()
        job.status = job.p?.version ? 'ready' : 'review'
      } catch (e) {
        job.status = 'error'
        job.error = String(e.message).slice(-600)
      }
      notify(job, 'state')
    })()
    return job
  }
  function start(job, render = true) {
    return execute(job, async () => {
      job.p = await createProject({
        ...job.source,
        dir: job.dir,
        signal: job.controller.signal,
        onEvent: (e) => {
          job.events.push(e)
          notify(job, 'event', e)
        },
      })
      notify(job, 'state')
      if (job.source.agents) {
        job.report = await modelTeam(job.p, { ...job.source.agents, options: job.source.options })
        job.source.options = job.report.options
      }
      if (render) await publish(job.p, job.source.options)
    })
  }
  const server = createServer(async (req, res) => {
    const json = (value, code = 200) => {
      res.writeHead(code, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(value))
    }
    try {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'"
      )
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Referrer-Policy', 'no-referrer')
      res.setHeader('Cache-Control', 'no-store')
      if (
        'http://' + req.headers.host !== origin ||
        (req.headers.origin && req.headers.origin !== origin) ||
        !req.url.startsWith(prefix)
      )
        return json({ error: 'Forbidden' }, 403)
      const url = new URL(req.url, origin),
        route = url.pathname.slice(prefix.length),
        id = url.searchParams.get('id')
      const job = id ? jobs.get(id) : active
      if (['GET', 'HEAD'].includes(req.method)) {
        if (
          [
            '',
            'app.js',
            'style.css',
            'index.html',
            'replay.js',
            'swarm.js',
            'motion.json',
            'sequence.js',
            'stage.js',
          ].includes(route)
        )
          return await send(req, res, join(assets, route || 'index.html'))
        if (route === 'events') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
          res.write(': stream\n\n')
          streams.add(res)
          res.on('close', () => streams.delete(res))
          return
        }
        if (route === 'state') return json(snapshot(job))
        if (!job) return json({ error: 'No project' }, 404)
        if (route === 'source') return await send(req, res, job.source.path)
        if (/^thumb-\d{3}\.jpg$/.test(route)) return await send(req, res, join(job.dir, route))
        if (
          [
            'cut.mp4',
            'edit.json',
            'captions.srt',
            'events.json',
            'actions.json',
            'timeline.xml',
            'verification.json',
          ].includes(route) &&
          job.p?.version
        ) {
          const v = Number(url.searchParams.get('v') || job.p.version)
          if (!Number.isInteger(v) || v < 1 || v > job.p.version) throw Error('Invalid version')
          return await send(
            req,
            res,
            join(job.dir, 'v' + v, route),
            url.searchParams.has('download') ? 'cocut-v' + v + '-' + route : null
          )
        }
      }
      if (req.method === 'POST' && req.headers['x-cocut'] === '1') {
        if (route === 'cancel' && job?.status === 'working') {
          job.controller.abort()
          return json({ ok: true })
        }
        if (active?.status === 'working') return json({ error: '请等待当前任务完成' }, 409)
        if (route === 'demo') {
          const next = start(register(await sample()))
          return json({ id: next.id })
        }
        if (route === 'upload') {
          const name = basename((url.searchParams.get('name') || '').slice(0, 240)),
            ext = extname(name).toLowerCase()
          if (
            !['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v'].includes(ext) ||
            !(+req.headers['content-length'] > 0 && +req.headers['content-length'] <= 4 * 1024 ** 3)
          )
            throw Error('请选择不超过 4 GB 的本地视频')
          const uid = randomUUID(),
            dir = join(root, uid),
            path = join(dir, 'input' + ext)
          await mkdir(dir, { recursive: true })
          try {
            await pipeline(req, createWriteStream(path, { flags: 'wx' }))
          } catch (e) {
            await rm(path, { force: true })
            throw e
          }
          register({ name, path }, uid)
          return json({ id: uid })
        }
        if (route === 'start' && job?.status === 'new') {
          const { options, subtitle, asr, script } = requestSchema.parse(await body(req))
          if (asr && !allowAsr) throw Error('转写需要 --asr')
          Object.assign(job.source, { options, subtitle, script, transcribe: asr ? transcribe : null })
          start(job)
          return json({ id: job.id })
        }
        if (job?.p && ['preview', 'render', 'restore'].includes(route)) {
          const { options, version, history, revision } = z
            .object({
              revision: z.number().int().nonnegative().default(0),
              version: z.number().int(),
              options: editSchema.optional(),
              history: z.number().int().positive().optional(),
            })
            .parse(await body(req))
          if (job.status === 'working' || active?.status === 'working')
            return json({ error: '任务正在执行' }, 409)
          if (job.controller.signal.aborted) return json({ error: '项目已取消，请重新导入素材' }, 409)
          if (board(job).revision !== revision) return json({ error: '协作建议已更新，请刷新确认' }, 409)
          if (job.p.version !== version) return json({ error: '版本已更新，请刷新' }, 409)
          if (route === 'restore' && history && history <= version)
            return json(JSON.parse(await readFile(join(job.dir, 'v' + history, 'options.json'), 'utf8')))
          if (route === 'preview' && options) return json(plan(job.p.analysis, options))
          if (route === 'render' && options) {
            plan(job.p.analysis, options)
            execute(job, () => publish(job.p, options))
            return json({ id: job.id })
          }
        }
      }
      return json({ error: 'Not found' }, 404)
    } catch (e) {
      if (!res.headersSent) json({ error: e.message.slice(0, 500) }, 400)
      else res.destroy()
    }
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  origin = 'http://127.0.0.1:' + server.address().port
  if (initial) start(register(initial))
  const close = () => {
    for (const j of jobs.values()) j.controller.abort()
    for (const r of streams) r.end()
    server.close()
    server.closeAllConnections()
  }
  return {
    url: origin + prefix,
    register,
    start,
    jobs,
    execute,
    notify,
    close,
    get active() {
      return active
    },
  }
}
