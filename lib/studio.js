import { createServer } from 'node:http'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, stat, rm, readFile } from 'node:fs/promises'
import { createReadStream, createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { basename, join, resolve, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { z } from 'zod'
import pkg from '../package.json' with { type: 'json' }
import { createProject, publish } from './project.js'
import { sample, editSchema, transcribe } from './options.js'
import { modelTeam, board, proposedOptions, propose, stepProposal } from './team.js'
import { Library, assetCommand, selectionSchema, mediaExt, atomicJson, under, readJSON } from './library.js'
import { realpath } from 'node:fs/promises'
import { plan } from './edit.js'
import { montageSource, montageFields } from './montage.js'
import { populateSample } from './sample-bin.js'
import { desktopDrafts, desktopInstalled } from './desktop.js'
import { captureReferences, currentReferences, localDraft } from './draft.js'
import { resolveLayers } from '../public/multitrack.js'
import { maxRefs, referenceKey } from '../public/references.js'
import { liveEditor } from './live.js'
import { canCopyFiles, maxPictures, referenceImages } from './reference-images.js'
const assets = fileURLToPath(new URL('../public/', import.meta.url))
const mime = {
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.jpeg': 'image/jpeg',
  '.m4v': 'video/mp4',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.aac': 'audio/aac',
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
    scriptCaptions: z.boolean().optional(),
    threshold: z.number().min(-85).max(-10).optional(),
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
  mediaRoot = process.cwd(),
  producer = false,
  embedded = false,
  resume,
  session = randomBytes(18).toString('hex'),
}) {
  root = resolve(root)
  await mkdir(root, { recursive: true })
  root = await realpath(root)
  mediaRoot = await realpath(mediaRoot)
  const producerKey = producer ? randomBytes(32).toString('hex') : null
  // Only a registered local MCP client ever learns this separate embed capability.
  const linked = producer && root === join(mediaRoot, '.cocut')
  const desktop = linked && desktopDrafts()
  // Diagnostic timestamps only. Never store an MCP request, file name,
  // resource handle, chat ID, clipboard contents or a capability URL.
  const panelActivity = {}
  let lastViewer,
    lastConnection = null,
    connectionId
  const framePath = embedded || linked ? 'embed-' + randomBytes(18).toString('hex') + '.html' : null
  if (!/^[a-f0-9]{36}$/.test(session)) throw Error('Invalid session')
  const prefix = '/' + session + '/'
  const lifetime = new AbortController()
  const copyImages = canCopyFiles() && referenceImages({ signal: lifetime.signal })
  const jobs = new Map(),
    streams = new Set()
  const live = liveEditor((client) => {
    for (const job of jobs.values())
      if (live.forget(job, client, job.chatContext?.selectionId))
        notify(job, 'browser-selection', { available: false })
  })
  let active, focused, origin
  function register(source, id = randomUUID()) {
    const job = {
      id,
      dir: join(root, id),
      source,
      status: 'new',
      events: [],
      controller: new AbortController(),
      playbacks: new Map(),
    }
    if (source.playlist) source.path = join(job.dir, 'reel.mp4')
    job.library = new Library({
      id,
      dir: job.dir,
      root,
      mediaRoot,
      source,
      signal: lifetime.signal,
      notify: (type, event) => notify(job, type, event),
    })
    jobs.set(id, job)
    return job
  }
  function notify(job, type, event) {
    for (const stream of streams)
      stream.write('data: ' + JSON.stringify({ id: job.id, type, event }) + '\n\n')
  }
  async function proposalsChanged(job, layers) {
    // The timeline highlight follows a moved clip. Previously attached @
    // references remain bound to the old revision and must not follow it.
    const s = job.library.selection
    try {
      if (!s?.clip || !['v2', 'v3', 'a2', 'a3'].includes(s.track)) return
      if (job.chatContext?.refs.some((x) => x.unsaved && x.clip === s.clip)) return
      const clip = proposedOptions(job).layers?.find((x) => x.id === s.clip && x.asset === s.asset)
      if (clip && ['at', 'frames', 'from', 'track'].every((k) => clip[k] === s[k])) return
      await job.library.select(
        clip
          ? {
              asset: clip.asset,
              clip: clip.id,
              track: clip.track,
              at: clip.at,
              from: clip.from,
              frames: clip.frames,
            }
          : null,
        job === (focused || active)
      )
    } finally {
      notify(job, 'proposals', { layers })
    }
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
        if (!p.edit || b.patches.size) draft = plan(p.analysis, options)
      } catch (e) {
        problem = e.message
      }
    const references = currentReferences(job)
    return {
      id,
      name: source.name || basename(source.path),
      demo: !!source.demo,
      ...job.library.snapshot(),
      references,
      liveGroup: live.active(job)?.selectionId,
      referencePins: references.map(referenceKey).filter((key) => job.chatContext?.pins?.includes(key)),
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
      proposalUndo: !!b?.undo.length,
      proposalRedo: !!b?.redo.length,
      published: p?.options,
    }
  }
  function execute(job, task) {
    if (job.status === 'working') throw Error('Project busy')
    active = focused = job
    if (job.p) {
      job.controller = new AbortController()
      job.p.signal = job.controller.signal
    }
    job.status = 'working'
    job.error = null
    notify(job, 'state')
    job.done = (async () => {
      try {
        await task()
        job.status = job.p?.version ? 'ready' : 'review'
      } catch (e) {
        job.status = job.controller.signal.aborted && job.p ? (job.p.version ? 'ready' : 'review') : 'error'
        job.error = job.controller.signal.aborted
          ? '已取消，之前的版本仍然保留'
          : String(e.message).slice(-600)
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
        library: job.library,
        signal: job.controller.signal,
        onEvent: (e) => {
          job.events.push(e)
          notify(job, 'event', e)
        },
      })
      job.p.library = job.library
      if (job.source.playlist) job.source.options.primary = job.p.analysis.reel.primary
      if (job.source.resume) {
        const saved = await stat(join(job.dir, 'library.json')).catch((e) => {
          if (e.code !== 'ENOENT') throw e
        })
        if (saved) await job.library.restore()
        if (job.p.edit.layers?.length)
          resolveLayers(
            job.p.edit.layers,
            job.library.snapshot().assets,
            job.p.edit.frames,
            job.p.analysis.meta.fps
          )
        await job.library.select(job.library.selection)
        job.events = job.p.events.slice()
        return
      }
      notify(job, 'state')
      if (job.source.demo && job.source.extras && !job.source.options.layers) {
        const layers = await populateSample(job)
        job.source.options = { ...job.source.options, layers }
        notify(job, 'state')
      }
      if (job.source.agents) {
        job.report = await modelTeam(job.p, { ...job.source.agents, options: job.source.options })
        job.source.options = job.report.options
      }
      if (render) await publish(job.p, job.source.options)
    })
  }
  async function reopen(raw, explicit) {
    const id = z.string().uuid().parse(raw)
    if (jobs.has(id)) return jobs.get(id)
    const dir = await under(root, join(root, id))
    if (dir !== join(root, id)) throw Error('Unsupported project link')
    const saved = await readJSON(await under(dir, join(dir, 'project.json')))
    const demo = await sample()
    const path = explicit?.path ? resolve(explicit.path) : saved.path
    if (typeof path !== 'string') throw Error('Missing project source')
    const bundled = path === demo.path
    if (!bundled && !explicit?.path) {
      if (!/\.(mov|mp4|mkv|webm|avi|m4v)$/i.test(path)) throw Error('Unsupported saved video')
      if (!(await under(dir, path).catch(() => null))) await under(mediaRoot, path)
    }
    if (explicit?.path && saved.path !== path) throw Error('Use the original source path when resuming')
    return start(register({ path, name: saved.name, resume: true, demo: bundled }, id))
  }
  const server = createServer(async (req, res) => {
    const json = (value, code = 200) => {
      res.writeHead(code, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(value))
    }
    try {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'"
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
        if (framePath && route === framePath && req.headers['sec-fetch-dest'] === 'iframe') {
          if (lastViewer) lastViewer.frameAt = new Date().toISOString()
          res.setHeader(
            'Content-Security-Policy',
            "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; base-uri 'none'; object-src 'none'"
          )
          return await send(req, res, join(assets, 'index.html'))
        }
        if (
          [
            '',
            'app.js',
            'changes.js',
            'storyboard.js',
            'painter.js',
            'graphics.js',
            'soundtrack.js',
            'audio-worker.js',
            'surface.css',
            'context.js',
            'composer.js',
            'references.js',
            'marquee.js',
            'capture.js',
            'library.js',
            'timeline.js',
            'editor.css',
            'multitrack.js',
            'monitor.js',
            'style.css',
            'index.html',
            'replay.js',
            'swarm.js',
            'motion.json',
            'cocut.svg',
            'wordmark.svg',
            'mark.js',
            'motion.js',
            'gestures.js',
            'sequence.js',
            'stage.js',
          ].includes(route)
        )
          return await send(req, res, join(assets, route || 'index.html'))
        if (route === 'events') {
          const client = z.string().uuid().nullable().parse(url.searchParams.get('client'))
          res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' })
          res.write(': stream\n\n')
          streams.add(res)
          live.attach(client, res)
          res.on('close', () => streams.delete(res))
          return
        }
        if (route === 'state' && job && url.searchParams.get('brief') === '1') {
          return json({
            id: job.id,
            version: job.p?.version,
            status: job.status,
            error: job.error,
            renderToken: job.renderToken,
            events: job.events.slice(-1),
          })
        }
        if (route === 'state') {
          const data = snapshot(job)
          if (job && copyImages) data.imageCopyLimit = maxPictures
          if (
            job &&
            desktop &&
            (req.headers['x-cocut-frame'] === framePath || (await desktopInstalled(mediaRoot)))
          )
            data.desktop = true
          return json(data)
        }
        if (!job) return json({ error: 'No project' }, 404)
        if (route === 'playback') {
          const token = url.searchParams.get('file')
          const item = job.playbacks.get(token)
          if (!item) return json({ error: 'Unknown playback' }, 404)
          return await send(
            req,
            res,
            await under(job.dir, item.mp4),
            url.searchParams.has('download') ? 'cocut-v' + item.version + '-replay.mp4' : null
          )
        }
        if (route === 'asset' || route === 'poster') {
          const rev = url.searchParams.get('rev')
          const item = job.library.get(url.searchParams.get('asset'), rev ? +rev : undefined)
          if (!item.path) return json({ error: '素材仍在生成' }, 409)
          return await send(req, res, route === 'asset' ? item.path : item.thumb)
        }
        if (route === 'library') return json(job.library.snapshot())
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
            'storyboard.json',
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
        if (
          linked &&
          route === 'desktop-status' &&
          req.headers['x-cocut-producer'] === producerKey &&
          !req.headers.origin
        )
          return json({
            studio: true,
            studioVersion: pkg.version,
            lastConnection,
            lastViewer,
            panelActivity,
          })
        if (job && linked && route === 'desktop-ready' && req.headers['x-cocut-frame'] === framePath) {
          const flags = z
            .object({
              context: z.boolean(),
              draft: z.boolean(),
              fullscreen: z.boolean(),
              presentation: z.boolean().optional(),
            })
            .strict()
            .parse(await body(req))
          connectionId = randomUUID()
          lastConnection = { at: new Date().toISOString(), ...flags }
          notify(job, 'desktop-ready', flags)
          return json({ ok: true, connectionId })
        }
        if (
          job &&
          linked &&
          req.headers['x-cocut-frame'] === framePath &&
          (route === 'desktop-pair' || route === 'desktop-restrict')
        ) {
          const peer = z.object({ client: z.string().uuid(), selectionId: z.string().uuid() })
          const data = await body(req)
          if (route === 'desktop-pair') {
            const { client, selectionId } = peer.strict().parse(data)
            live.pair(job, client, selectionId)
          } else {
            const { client, selectionId, keys } = peer
              .extend({ keys: z.array(z.string().min(1).max(256)).max(maxRefs - 1) })
              .strict()
              .parse(data)
            live.restrict(job, client, selectionId, keys)
          }
          return json({ ok: true })
        }
        // Local diagnostics describe the latest attached editor only. Content,
        // project IDs and draft text are never part of an acknowledgement.
        if (job && linked && route === 'desktop-accepted' && req.headers['x-cocut-frame'] === framePath) {
          const ack = z
            .object({
              connectionId: z.string().uuid(),
              kind: z.enum(['selection', 'draft']),
              count: z.number().int().min(0).max(maxRefs),
              peer: z
                .object({ client: z.string().uuid(), selectionId: z.string().uuid() })
                .strict()
                .optional(),
            })
            .strict()
            .parse(await body(req))
          if (!lastConnection || ack.connectionId !== connectionId)
            return json({ error: '连接已切换' }, 409)
          const isDraft = ack.kind === 'draft'
          if (isDraft ? !lastConnection.draft : !lastConnection.context || !ack.count)
            return json({ error: '当前连接不支持此操作' }, 400)
          lastConnection[isDraft ? 'lastDraft' : 'lastSelection'] = {
            at: new Date().toISOString(),
            count: ack.count,
          }
          if (ack.peer && !isDraft)
            live.acknowledge(
              job,
              ack.peer.client,
              ack.peer.selectionId,
              ack.count,
              !!lastConnection.presentation
            )
          return json({ ok: true })
        }
        if (
          route === 'mcp' &&
          linked &&
          req.headers['x-cocut-producer'] === producerKey &&
          !req.headers.origin
        ) {
          const { handleStudioRequest } = await import('./connected.js')
          const payload = await body(req)
          const panel = url.searchParams.get('panel') === '1'
          if (panel && payload?.method === 'initialize') panelActivity.bridgeAt = new Date().toISOString()
          if (payload?.method === 'resources/read' && /^ui:\/\/cocut\/studio-/.test(payload.params?.uri))
            panelActivity.requestedAt = new Date().toISOString()
          if (
            payload?.method === 'tools/call' &&
            ['swarm_project', 'swarm_panel'].includes(payload.params?.name)
          )
            panelActivity.launchAt = new Date().toISOString()
          return await handleStudioRequest(req, res, payload, app, mediaRoot, allowAsr, panel)
        }
        if (
          job &&
          route === 'bridge' &&
          producerKey &&
          req.headers['x-cocut-producer'] === producerKey &&
          !req.headers.origin
        ) {
          const message = await body(req)
          if (message.action === 'selection-context') {
            const owner = id ? job : focused || active
            const current = live.active(owner)
            if (!current) return json({ live: false, references: [] })
            const { project, selectionId, version, revision, updated, refs } = current
            return json({
              live: true,
              project,
              selectionId,
              version,
              revision,
              updated,
              references: refs.map(
                ({
                  asset,
                  clip,
                  track,
                  at,
                  frames,
                  from,
                  cue,
                  mediaRevision,
                  capture,
                  decision,
                  original,
                }) => ({
                  capture,
                  decision,
                  original,
                  asset,
                  clip,
                  track,
                  at,
                  frames,
                  from,
                  cue,
                  mediaRevision,
                })
              ),
            })
          }
          if (message.action === 'place') {
            const { patch, baseVersion, replaceRevision } = message
            const response = propose(job, patch, baseVersion, replaceRevision)
            await proposalsChanged(job, patch.layers)
            return json(response)
          }
          if (message.action === 'timeline') {
            if (!job.p) throw Error('Wait for analysis')
            const opts = proposedOptions(job)
            return json({
              id: job.id,
              version: job.p.version,
              revision: board(job).revision,
              meta: job.p.analysis.meta,
              edit: plan(job.p.analysis, opts),
            })
          }
          const request = assetCommand.parse(message)
          if (request.action === 'selected') return json(live.selected(job))
          return json(await job.library.command(request))
        }
        if (job && route === 'editor-result') {
          live.reply(job, await body(req))
          return json({ ok: true })
        }
        // A user-initiated editor command only. No image bytes, filenames or
        // destination app can be supplied by the requester or via MCP.
        if (job && route === 'copy-images') {
          if (
            !copyImages ||
            req.headers.origin !== origin ||
            req.headers['sec-fetch-site'] !== 'same-origin'
          )
            return json({ error: '请从本机剪辑台复制选区' }, 403)
          const { client, selectionId } = z
            .object({ client: z.string().uuid(), selectionId: z.string().uuid() })
            .strict()
            .parse(await body(req))
          const current = () => live.active(job)
          const owner = current()
          if (!owner || owner.client !== client || owner.selectionId !== selectionId)
            return json({ error: '选区已更新，请重新选择' }, 409)
          return json(await copyImages(job, owner, current))
        }
        if (job && route === 'release-references') {
          const { client, selectionId } = z
            .object({
              client: z.string().uuid(),
              selectionId: z.string().uuid(),
            })
            .strict()
            .parse(await body(req))
          if (live.forget(job, client, selectionId)) notify(job, 'browser-selection', { available: false })
          return json({ ok: true })
        }
        if (job && route === 'references') {
          const { selection, pinCount = 0, client, selectionId, images, ...input } = await body(req)
          if (client !== undefined || selectionId !== undefined) {
            z.string().uuid().parse(client)
            z.string().uuid().parse(selectionId)
          }
          if (images !== undefined && !live.connected(client)) throw Error('框选截图需要在线剪辑台')
          const current = captureReferences(job, snapshot(job), input, images)
          // The composer puts explicit @ picks before the temporary selection.
          const count = z.number().int().min(0).max(current.refs.length).parse(pinCount)
          const pins = current.refs.slice(0, count).map(referenceKey)
          const picked = selection === undefined ? undefined : selectionSchema.parse(selection)
          // Commit the group in arrival order, never in filesystem completion order.
          const previous = job.chatContext
          const group = { ...current, pins, client, selectionId, updated: Date.now() }
          if (framePath && req.headers['x-cocut-frame'] === framePath) group.embedded = true
          job.chatContext = group
          focused = job
          try {
            if (picked !== undefined) await job.library.select(picked)
          } catch (error) {
            if (job.chatContext === group) job.chatContext = previous
            throw error
          }
          if (job.chatContext === group) {
            live.release(job, previous)
            // Disclose only availability to unpaired viewers, never the
            // selection, its ID, or its file names.
            const ready = (item) =>
              !!(item?.client && !item.embedded && item.refs.length && !item.refs.some((r) => r.unsaved))
            if (ready(previous) !== ready(group) || previous?.client !== group.client)
              notify(job, 'browser-selection', { available: ready(group) })
          }
          return json({ ok: true })
        }
        if (job && desktop && (route === 'desktop-open' || route === 'desktop-take')) {
          if (route === 'desktop-take' && req.headers['x-cocut-frame'] !== framePath)
            return json({ error: '请从可剪插件打开草稿' }, 403)
          if (!(await desktopInstalled(mediaRoot))) throw Error('请检查可剪的 Codex 插件是否已安装')
          const message = await body(req)
          const op = route === 'desktop-open' ? 'open' : 'take'
          return json(desktop[op](job, snapshot(job), message))
        }
        if (job && route === 'codex-draft') {
          const message = await body(req)
          return json(await localDraft(job, snapshot(job), message))
        }
        if (job && route === 'selection') {
          await job.library.select(selectionSchema.parse(await body(req)))
          job.chatContext = undefined
          focused = job
          return json({ ok: true })
        }
        if (job && route === 'drop') {
          const name = basename((url.searchParams.get('name') || '').slice(0, 200)),
            size = +req.headers['content-length']
          if (!mediaExt.test(name) || !(size > 0 && size <= 4 * 1024 ** 3))
            throw Error('支持不超过 4 GB 的本地视频、图片和音频')
          const it = job.library.create(name)
          const path = join(job.dir, 'upload-' + it.id + extname(name).toLowerCase())
          await mkdir(job.dir, { recursive: true })
          try {
            it.status = 'uploading'
            await job.library.changed(it)
            await pipeline(req, createWriteStream(path, { flags: 'wx' }))
            await job.library.ingest(it, path, { uploaded: true })
            return json({ asset: it.id, revision: it.revision })
          } catch {
            if (it.status === 'uploading') {
              it.status = 'failed'
              it.message = '未能读取素材'
              await job.library.changed(it)
            }
            return json({ error: '导入失败，检查文件内容和编码' }, 400)
          } finally {
            await rm(path, { force: true })
          }
        }
        if (route === 'cancel' && job?.status === 'working') {
          job.controller.abort()
          return json({ ok: true })
        }
        if (active?.status === 'working') return json({ error: '请等待当前任务完成' }, 409)
        if (route === 'demo') {
          const next = start(register({ ...(await sample()), extras: true }))
          return json({ id: next.id })
        }
        if (job && route === 'montage') {
          if (!job.p || job.status === 'working') throw Error('请等待当前项目就绪')
          const { clips, ...config } = z
            .object({
              clips: z
                .array(
                  z.object({
                    asset: z.union([z.literal('main'), z.string().uuid()]),
                    revision: z.number().int().positive(),
                  })
                )
                .min(2)
                .max(24),
              ...montageFields,
            })
            .strict()
            .parse(await body(req))
          if (new Set(clips.map((c) => c.asset)).size !== clips.length) throw Error('视频不能重复选择')
          const files = clips.map(({ asset, revision }) => {
            if (asset === 'main')
              return { path: job.source.path, name: job.source.name || basename(job.source.path) }
            const item = job.library.get(asset)
            if (item.revision !== revision || item.kind !== 'video' || item.status !== 'ready')
              throw Error('素材未就绪或已更新，请重新选择')
            return { path: item.path, name: item.name }
          })
          const next = start(register(montageSource(files, config)))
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
          const { options, subtitle, asr, script, scriptCaptions, threshold } = requestSchema.parse(
            await body(req)
          )
          if (asr && !allowAsr) throw Error('转写需要 --asr')
          Object.assign(job.source, {
            options,
            subtitle,
            script,
            scriptCaptions,
            threshold,
            transcribe: asr ? transcribe : null,
          })
          start(job)
          return json({ id: job.id })
        }
        if (route === 'playback' && job?.p) {
          const { playback, playbackOptions } = await import('./playback.js')
          const opts = playbackOptions.parse(await body(req))
          if (!opts.version || opts.version !== job.p.version)
            return json({ error: '成片已更新，请重新打开导出菜单' }, 409)
          const key = JSON.stringify(opts)
          const existing = [...job.playbacks.values()].find((x) => x.key === key)
          if (existing) return json(existing.response)
          if (job.drawing) return json({ error: '已有协作回放正在生成' }, 409)
          job.drawing = true
          try {
            const { mp4, ...info } = await playback(job.dir, opts, lifetime.signal)
            const file = randomUUID()
            const response = { ...info, file }
            job.playbacks.set(file, { key, mp4, version: opts.version, response })
            return json(response)
          } finally {
            job.drawing = false
          }
        }
        if (job?.p && ['preview', 'render', 'restore', 'proposal-history'].includes(route)) {
          const { options, version, history, revision, direction, editorRequest, renderToken } = z
            .object({
              revision: z.number().int().nonnegative().default(0),
              version: z.number().int(),
              options: editSchema.optional(),
              history: z.number().int().positive().optional(),
              direction: z.enum(['undo', 'redo']).optional(),
              editorRequest: z.string().uuid().optional(),
              renderToken: z.string().uuid().optional(),
            })
            .parse(await body(req))
          if (job.status === 'working' || active?.status === 'working')
            return json({ error: '任务正在执行' }, 409)
          if (board(job).revision !== revision) return json({ error: '协作建议已更新，请刷新确认' }, 409)
          if (job.p.version !== version) return json({ error: '版本已更新，请刷新' }, 409)
          if (route === 'proposal-history' && direction) {
            stepProposal(job, direction)
            await proposalsChanged(job)
            return json({ revision: board(job).revision })
          }
          if (route === 'restore' && history && history <= version)
            return json(JSON.parse(await readFile(join(job.dir, 'v' + history, 'options.json'), 'utf8')))
          if (route === 'preview' && options) {
            if (editorRequest && !live.valid(job, editorRequest))
              return json({ error: '这次预览已过期或选区已改变，请重新读取选区' }, 409)
            const edit = plan(job.p.analysis, options)
            if (edit.layers)
              edit.layers = resolveLayers(
                edit.layers,
                job.library.snapshot().assets,
                edit.frames,
                job.p.analysis.meta.fps
              )
            return json(edit)
          }
          if (route === 'render' && options) {
            plan(job.p.analysis, options)
            execute(job, async () => {
              job.renderToken = renderToken
              try {
                await publish(job.p, options, history)
              } finally {
                delete job.renderToken
              }
            })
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
  if (producerKey) await atomicJson(join(root, 'studio.json'), { url: origin + prefix, key: producerKey })
  try {
    if (resume) await reopen(resume, initial)
    else if (initial) start(register(initial))
  } catch (e) {
    server.close()
    throw e
  }
  const close = () => {
    lifetime.abort()
    if (desktop) desktop.close()
    for (const j of jobs.values()) {
      j.library.close()
      j.controller.abort()
    }
    for (const r of streams) r.end()
    server.close()
    server.closeAllConnections()
  }
  const app = {
    live,
    // Report handoff stages, never filenames, document URIs or chat content.
    viewerRequested(type) {
      lastViewer = { type, requestedAt: new Date().toISOString() }
    },
    panelServed() {
      panelActivity.servedAt = new Date().toISOString()
    },
    url: origin + prefix,
    frame: framePath ? origin + prefix + framePath : undefined,
    snapshot,
    register,
    reopen,
    start,
    jobs,
    execute,
    proposalsChanged,
    close,
    // A selection in another open tab must not change which render owns the lock.
    get focused() {
      return focused || active
    },
    get active() {
      return active
    },
  }
  return app
}
