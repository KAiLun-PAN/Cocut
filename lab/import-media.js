import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { appendFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { z } from 'zod'
import { mediaExt } from '../lib/library.js'
import { endpoint } from './bridge.js'
import { studio } from './studio.js'
import { importBinFile } from './insert-asset.js'

const chunk = z
  .object({
    project: z.string().uuid(),
    token: z.string().uuid().optional(),
    at: z.number().int().nonnegative(),
    name: z.string().max(512),
    data: z.string().min(1).max(262144).base64(),
    done: z.boolean(),
  })
  .strict()

export async function uploadStudioMedia(body) {
  const parsed = chunk.safeParse(body)
  if (!parsed.success) throw Error('请重新拖入素材')
  const { name } = parsed.data
  if (basename(name) !== name || /[\\\x00-\x1f]/.test(name) || !mediaExt.test(name))
    throw Error('请拖入本地图片、视频或音频')
  return upload(parsed.data)
}

// Lab and Studio share the transport. The client only supplies bytes and a
// display name. Never use a dropped path or send Studio files to another app.
const uploads = new Map()
export async function upload({ project, token, at, done, data, name, type }) {
  if (!token && at === 0 && uploads.size < 4) {
    token = randomUUID()
    const u = { offset: 0, project, name, type, busy: true }
    uploads.set(token, u)
    try {
      if (project && (await studio()).p.id !== project) throw Error('工程已变化，请重新拖入素材')
      u.dir = await mkdtemp(join(tmpdir(), 'cocut-upload-'))
      u.file = join(u.dir, 'media' + (project ? extname(name).toLowerCase() : ''))
      u.busy = false
    } catch (e) {
      uploads.delete(token)
      throw e
    }
  }
  const u = uploads.get(token)
  if (!u || u.busy || at !== u.offset || u.project !== project || u.name !== name || u.type !== type)
    throw Error('请重新导入素材')
  const dispose = () => {
    uploads.delete(token)
    return rm(u.dir, { recursive: true, force: true })
  }
  clearTimeout(u.timer)
  u.busy = true
  try {
    const bytes = Buffer.from(data, 'base64')
    if (!bytes.length || at + bytes.length > 512 * 1024 * 1024) throw Error('素材大小无效')
    await appendFile(u.file, bytes)
    u.offset += bytes.length
    if (!done) {
      u.timer = setTimeout(dispose, 120000).unref()
      u.busy = false
      return { token }
    }
    if (project) {
      const context = await studio()
      if (context.p.id !== project) throw Error('工程已变化，请重新拖入素材')
      const item = await importBinFile({ ...context }, name, u.file)
      return { id: item.id + '-v' + item.revision, name: item.name, kind: item.kind }
    }
    const res = await fetch(endpoint() + 'upload?' + new URLSearchParams({ name, type }), {
      method: 'POST',
      redirect: 'error',
      headers: { 'X-Cocut': '1', 'Content-Length': String(u.offset) },
      body: createReadStream(u.file),
      duplex: 'half',
    })
    const item = await res.json()
    if (!res.ok) throw Error(item.error)
    return item
  } finally {
    if (u.busy) await dispose()
  }
}
