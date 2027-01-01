import { peaks } from './wave.js'
import { createServer } from 'node:http'
import {
  createReadStream,
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync,
  existsSync,
  createWriteStream,
  statSync,
} from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { randomUUID, randomBytes } from 'node:crypto'
import { resolve, join, extname, basename } from 'node:path'
import { change, selection, restoreSelection, scoped, fps, find } from './web/core.js'
import { run, probe, encode } from '../lib/media.js'
import { assetFlags } from '../lib/library.js'
import { render } from './render.js'
const root = resolve(process.argv[2] || 'runs/lab'),
  web = join(import.meta.dirname, 'web')
const file = join(root, 'session.json'),
  read = (f) => JSON.parse(readFileSync(f, 'utf8'))
const initial = read(join(root, 'start.json'))
let db = existsSync(file) ? read(file) : { p: initial, undo: [], redo: [], events: [] }
// Refresh pre-0.6.2 envelopes in memory, including restored undo snapshots.
for (const project of [initial, db.p, ...db.undo, ...db.redo]) {
  for (const asset of project.assets) {
    if (
      (asset.kind === 'audio' || asset.audio) &&
      !asset.wave?.packed &&
      asset.file &&
      basename(asset.file) === asset.file
    ) {
      try {
        asset.wave = await peaks(join(root, 'media', asset.file))
      } catch {
        asset.waveUnavailable = true
      }
    }
  }
}
// A developer hot restart may explicitly retain the current tab. Normal launches always rotate the URL.
const resume = process.argv.includes('--resume-tab')
  ? new URL(readFileSync(join(root, 'endpoint'), 'utf8').trim())
  : null
if (resume && !/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{36}\/$/.test(resume.href))
  throw Error('无效的本机地址')
const prefix = resume?.pathname || '/' + randomBytes(18).toString('hex') + '/',
  clients = new Set(),
  pending = new Map()
let origin,
  focused,
  exporting = false
// UI references have their own short-lived cache. Selecting a frame must
// never publish a project version or add an entry to user undo history.
const focusPath = join(root, 'selection.json')
try {
  focused = restoreSelection(db.p, read(focusPath))
  if (!focused) rmSync(focusPath, { force: true })
} catch (e) {
  if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e
}
function setFocus(next) {
  if (next?.frame || next?.items.length) {
    const temp = focusPath + '.' + randomUUID()
    writeFileSync(temp, JSON.stringify(next), { flag: 'wx', mode: 0o600 })
    renameSync(temp, focusPath)
  } else if (focused) rmSync(focusPath, { force: true })
  focused = next
  return focused
}
function snapshot() {
  return {
    p: db.p,
    undo: !!db.undo.length,
    redo: !!db.redo.length,
    events: db.events,
    pending: [...pending.values()],
    exporting,
  }
}
function signal() {
  for (const c of clients) c.write('data: refresh\n\n')
}
function event(label, actor = '我') {
  db.events.unshift({ label, actor, time: Date.now() })
  db.events.length = Math.min(db.events.length, 32)
}
function save() {
  const tmp = file + '.tmp'
  writeFileSync(tmp, JSON.stringify(db), { mode: 0o600 })
  renameSync(tmp, file)
  signal()
}
function publish(next, label, actor, history, author = 'user') {
  db.undoAuthors ??= db.undo.map(() => 'user')
  db.redoAuthors ??= db.redo.map(() => 'user')
  const old = db.p
  if (history) {
    author = db[history + 'Authors'].pop()
    db[history === 'undo' ? 'redoAuthors' : 'undoAuthors'].push(author)
    db[history].pop()
    db[history === 'undo' ? 'redo' : 'undo'].push(old)
  } else {
    db.undoAuthors = [...db.undoAuthors.slice(-19), author]
    db.redoAuthors = []
    db.undo = [...db.undo.slice(-19), old]
    db.redo = []
  }
  db.p = { ...next, revision: old.revision + 1 }
  event(label, actor)
  setFocus(null)
  for (const [id, r] of pending) if (history || !valid(r)) pending.delete(id)
  save()
  return author
}
function valid(r) {
  return r.before.every(
    (c) =>
      JSON.stringify(c) === JSON.stringify(db.p.clips.find((x) => x.id === c.id)) &&
      !find(db.p.tracks, c.track).locked
  )
}
async function upload(req, params) {
  const name = basename(params.get('name') || '').slice(0, 128),
    ext = extname(name).toLowerCase()
  const id = randomUUID(),
    file = id + ext,
    path = join(root, 'media', file)
  if (
    !/^[.](mp4|webm|mov|m4a|wav|mp3|png|jpg|jpeg|webp)$/.test(ext) ||
    Number(req.headers['content-length']) > 512 * 1024 * 1024
  )
    throw Error('请上传 512 MB 以下的预览视频、音频或图片')
  let bytes = 0
  await pipeline(
    req,
    async function* (source) {
      for await (const chunk of source) {
        bytes += chunk.length
        if (bytes > 512 * 1024 * 1024) throw Error('文件过大')
        yield chunk
      }
    },
    createWriteStream(path, { flags: 'wx' })
  )
  const info = JSON.parse(
    await run(probe, [
      '-v',
      'error',
      ...assetFlags,
      '-show_entries',
      'stream=codec_type,width,height:format=duration',
      '-of',
      'json',
      path,
    ])
  )
  const video = info.streams.some((s) => s.codec_type === 'video'),
    audio = info.streams.some((s) => s.codec_type === 'audio')
  const kind = /^\.(png|jpe?g|webp)$/.test(ext) ? 'image' : video ? 'video' : 'audio'
  const frames =
    kind === 'image' ? null : Math.floor(Number(info.format.duration) * fps(db.p.rate) + 0.0001)
  if ((!video && !audio) || (kind !== 'image' && !(frames > 0))) throw Error('素材没有可用的时长')
  const item = {
    id,
    name,
    kind,
    file,
    audio,
    frames,
    type: params.get('type')?.trim().slice(0, 48) || kind,
  }
  if (video) {
    item.poster = id + '.jpg'
    await encode([
      ...assetFlags,
      '-i',
      path,
      '-frames:v',
      '1',
      '-vf',
      'scale=220:-2',
      join(root, 'media', item.poster),
    ])
  }
  if (audio && kind !== 'image') item.wave = await peaks(path)
  const code = params.get('code')
  if (
    code &&
    /^[0-9a-f-]{36}\.(?:mjs|js|jsx|tsx|py|json|html|svg)$/.test(code) &&
    existsSync(join(root, 'media', code))
  )
    item.code = code
  const plugin = db.p.plugins?.find((q) => q.type === item.type)
  Object.assign(item, { label: plugin?.label || item.type, color: plugin?.color || '#81b1ff' })
  const previous = focused
  publish({ ...db.p, assets: [...db.p.assets, item] }, '导入 ' + name)
  if (previous) setFocus({ ...previous, selectionId: randomUUID(), revision: db.p.revision })
  return item
}
function submit(b) {
  const p = db.p
  if (b.action === 'accept' || b.action === 'reject') {
    const r = pending.get(b.id)
    if (!r || !valid(r)) throw Error('该提案已过期，请重新读取选区')
    if (b.action === 'reject') {
      pending.delete(r.id)
      event('已放弃 ' + r.label)
      save()
      return {}
    }
    const next = change(p, r.ops)
    pending.delete(r.id)
    publish(next, '已应用 · ' + r.label, r.actor, undefined, 'ai')
    return {}
  }
  if (b.revision !== p.revision) throw Error('工程版本已变化，请重新读取')
  const actor = String(b.actor || '我').slice(0, 40),
    label = String(b.label || '更新工程').slice(0, 120)
  if (b.action === 'focus') {
    if (b.project !== undefined && b.project !== p.id) throw Error('工程已变化，请重新选择')
    const context = selection(p, b.picks, b.frame, b.region, b.assetPick)
    const instruction = String(b.instruction || '').slice(0, 2000)
    const same =
      focused?.revision === p.revision &&
      focused.instruction === instruction &&
      JSON.stringify(focused.asset) === JSON.stringify(context.asset) &&
      JSON.stringify(focused.frame) === JSON.stringify(context.frame) &&
      JSON.stringify(focused.items) === JSON.stringify(context.items)
    return setFocus({
      ...context,
      selectionId: same ? focused.selectionId : randomUUID(),
      instruction,
      updated: Date.now(),
    })
  }
  if (b.action === 'propose') {
    if (
      !focused?.items.length ||
      focused.selectionId !== b.selectionId ||
      Date.now() - focused.updated >= 900000
    )
      throw Error('选区已变化，请重新读取')
    const ops = scoped(p, focused, b.edits)
    change(p, ops)
    const before = ops.map((o) => find(p.clips, o.id))
    const r = { id: randomUUID(), ops, before, actor, label }
    if (pending.size >= 24) throw Error('请先处理已有提案')
    pending.set(r.id, r)
    event('待预览 · ' + label, actor)
    signal()
    return { proposal: r.id }
  }
  if (b.action === 'progress') {
    event(label, actor)
    signal()
    return {}
  }
  if (b.action === 'undo' || b.action === 'redo') {
    const last = db[b.action].at(-1)
    if (!last) throw Error('没有可用版本')
    const author = publish(last, b.action === 'undo' ? '撤销' : '重做', actor, b.action)
    return { author, revision: db.p.revision }
  } else if (b.action === 'reset') publish(initial, '恢复体验工程', actor)
  else if (b.action === 'apply') publish(change(p, b.ops), label, actor)
  else if (b.action === 'plugin') {
    const { type, label, color } = b.plugin
    if (
      !/^[\w.-]{1,48}$/.test(type) ||
      !/^#[a-f0-9]{6}$/i.test(color) ||
      typeof label !== 'string' ||
      !label.trim()
    )
      throw Error('请检查类型、名称和色值')
    const plugins = (p.plugins || []).filter((x) => x.type !== type)
    plugins.push({ type, label: label.slice(0, 40), color })
    publish({ ...p, plugins }, '注册类型 · ' + label, actor)
  } else throw Error('未知命令')
  return { revision: db.p.revision }
}
const types = {
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.svg': 'image/svg+xml',
}
function send(req, res, path) {
  const size = statSync(path).size
  res.setHeader('Content-Type', types[extname(path)] || 'application/octet-stream')
  res.setHeader('Accept-Ranges', 'bytes')
  let start = 0,
    end = size - 1
  if (req.headers.range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range)
    if (!m) return res.writeHead(416).end()
    start = m[1] ? +m[1] : Math.max(0, size - Number(m[2]))
    if (m[1] && m[2]) end = Math.min(end, +m[2])
    if (start > end) return res.writeHead(416).end()
    res.statusCode = 206
    res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`)
  }
  res.setHeader('Content-Length', end - start + 1)
  if (req.method === 'HEAD') return res.end()
  createReadStream(path, { start, end })
    .on('error', () => res.destroy())
    .pipe(res)
}
const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'"
  )
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  const json = (x) => res.end(JSON.stringify(x))
  try {
    if (
      'http://' + req.headers.host !== origin ||
      (req.headers.origin && req.headers.origin !== origin) ||
      !req.url.startsWith(prefix)
    )
      return res.writeHead(403).end()
    const u = new URL(req.url, origin),
      route = u.pathname.slice(prefix.length)
    if (req.method === 'POST') {
      if (req.headers['x-cocut'] !== '1') throw Error('请从本地剪辑台操作')
      if (route === 'upload') return json(await upload(req, u.searchParams))
      let text = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        text += chunk
        if (text.length > 512000) throw Error('数据过长')
      }
      const b = JSON.parse(text)
      if (route === 'action') return json(submit(b))
      if (route === 'export') {
        if (exporting || db.p.revision !== b.revision) throw Error('正在导出或版本已变化')
        const p = db.p,
          name = 'CoCut-r' + p.revision + '.mp4'
        exporting = true
        signal()
        try {
          await render(p, root, join(root, name))
          event('导出 ' + name, 'CoCut')
          save()
          return json({ name })
        } finally {
          exporting = false
          signal()
        }
      }
    }
    if (route === 'state') return json(snapshot())
    if (route === 'selection')
      return json(focused && Date.now() - focused.updated < 900000 ? focused : { items: [] })
    if (route === 'events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      clients.add(res)
      res.write('data: ready\n\n')
      res.on('close', () => clients.delete(res))
      return
    }
    if (/^CoCut-r\d+\.mp4$/.test(route)) {
      res.setHeader('Content-Disposition', 'attachment; filename="' + route + '"')
      return send(req, res, join(root, route))
    }
    if (route.startsWith('media/')) {
      const name = decodeURIComponent(route.slice(6))
      if (
        basename(name) === name &&
        (db.p.assets.some((m) => m.file === name || m.poster === name) ||
          db.p.clips.some((c) => c.poster === name))
      )
        return send(req, res, join(root, 'media', name))
    }
    if (
      ['mark.js', 'motion.js', 'motion.json', 'graphics.js', 'painter.js', 'storyboard.js'].includes(route)
    )
      return send(req, res, join(web, '../../public', route))
    if (route === 'cocut.svg') return send(req, res, join(web, '../../public/cocut.svg'))
    if (
      [
        '',
        'index.html',
        'style.css',
        'caption.css',
        'drag.css',
        'caption.js',
        'zoom.js',
        'player.js',
        'app.js',
        'scene.js',
        'scene-render.js',
        'v2.js',
        'v2.css',
        'drop-media.js',
        'controls.js',
        'crew.js',
        'swarm.js',
        'core.js',
        'paint.js',
        'references.js',
        'region.js',
      ].includes(route)
    )
      return send(req, res, join(web, route || 'index.html'))
    res.writeHead(404).end()
  } catch (e) {
    if (!res.headersSent) {
      res.statusCode = 400
      json({ error: e.message.slice(-400) })
    } else res.destroy()
  }
})
server.listen(Number(resume?.port || 0), '127.0.0.1', () => {
  origin = 'http://127.0.0.1:' + server.address().port
  writeFileSync(join(root, 'endpoint'), origin + prefix, { mode: 0o600 })
  console.log('CoCut', origin + prefix)
})
