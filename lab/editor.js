import { startExport, studioProgress } from './export.js'
import { commitStudio, submitManual } from './writeback.js'
import { studio, binding, studioFocus, studioSelection } from './studio.js'
import { ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { randomUUID, createHash } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, appendFile, rm, readFile } from 'node:fs/promises'
import { createReadStream, existsSync } from 'node:fs'
import { request, endpoint, root } from './bridge.js'
import { createNative } from './native.js'
import { still } from './still.js'
import { cleanFrame } from './clean-frame.js'
import { preview } from './preview.js'
import { inVideoProject } from './video-result.js'

export async function appHtml(createTransport = createNative, boundId = null) {
  const web = (name) => readFile(join(import.meta.dirname, 'web', name), 'utf8')
  const html = await web('index.html')
  const styles = ['style.css', 'caption.css', 'drag.css']
  const css = (await Promise.all(styles.map(web))).join('\n')
  const icon = await readFile(join(import.meta.dirname, '../public/cocut.svg'), 'base64')
  // Local named imports may wrap over several lines after formatting.
  const graphics = (
    await Promise.all(
      ['painter', 'storyboard', 'graphics'].map((name) => web('../../public/' + name + '.js'))
    )
  )
    .join('\n')
    .replace(/^import .*$/gm, '')
    .replace(/^export /gm, '')
  const js = (
    await Promise.all(
      [
        '../../public/mark.js',
        '../../public/motion.js',
        'swarm.js',
        'core.js',
        'paint.js',
        'references.js',
        'region.js',
        'crew.js',
        'caption.js',
        'zoom.js',
        'player.js',
        'app.js',
      ].map(web)
    )
  )
    .join('\n')
    .replace(/^import (?:\{[^}]*\}|\w+) from [^\n]+$/gm, '')
    .replace(/^export /gm, '')
  const script =
    '(()=>{"use strict";const native=(' +
    createTransport.toString() +
    ')(references,' +
    JSON.stringify(boundId) +
    ');\n' +
    'const motionPaths=' +
    (await web('../../public/motion.json')) +
    ';\n' +
    'const {captionLayout,drawTitles,titleState}=(()=>{' +
    graphics +
    '\nreturn {captionLayout,drawTitles,titleState}})();\n' +
    js +
    '\n})()'
  return html
    .replaceAll('cocut.svg', 'data:image/svg+xml;base64,' + icon)
    .replace('<link rel="stylesheet" href="caption.css" />', '')
    .replace('<link rel="stylesheet" href="drag.css" />', '')
    .replace('<link rel="stylesheet" href="style.css" />', () => '<style>' + css + '</style>')
    .replace(
      '<script type="module" src="app.js"></script>',
      () => '<script>' + script.replace(/<\/script/gi, '<\\/script') + '</script>'
    )
}
const uploads = new Map()
async function upload({ token, at, done, data, name, type }) {
  if (!token && at === 0 && uploads.size < 4) {
    const dir = await mkdtemp(join(tmpdir(), 'cocut-upload-'))
    token = randomUUID()
    const dispose = () => {
      uploads.delete(token)
      return rm(dir, { recursive: true, force: true })
    }
    uploads.set(token, { dispose, file: join(dir, 'media'), offset: 0, name, type })
  }
  const u = uploads.get(token)
  if (!u || u.busy || at !== u.offset || u.name !== name || u.type !== type) throw Error('请重新导入素材')
  clearTimeout(u.timer)
  u.busy = true
  try {
    const bytes = Buffer.from(data, 'base64')
    if (!bytes.length || at + bytes.length > 512 * 1024 * 1024) throw Error('素材大小无效')
    await appendFile(u.file, bytes)
    u.offset += bytes.length
    if (!done) {
      u.timer = setTimeout(u.dispose, 120000).unref()
      u.busy = false
      return { token }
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
    if (u.busy) await u.dispose()
  }
}
function resource(url, value) {
  return { contents: [{ uri: url.href, mimeType: 'application/json', text: JSON.stringify(value) }] }
}
export function registerEditor(mcp, ensureLab, boundId = null) {
  const template = (path) => new ResourceTemplate('cocut-lab://editor/' + path, { list: undefined })
  const json = { mimeType: 'application/json' }
  const state = async () => {
    const s = await request('state')
    return { ...s, stamp: createHash('sha256').update(JSON.stringify(s)).digest('hex') }
  }
  mcp.registerResource('Lab state', template('{name}'), json, async (url, { name }) => {
    if (boundId) {
      if (name === 'binding') return resource(url, true)
      throw Error('仅支持当前 Studio 工程')
    }
    if (name === 'binding') return resource(url, !!(await binding()))
    if (name === 'state') {
      await ensureLab()
      return resource(url, await state())
    }
    if (name === 'selection') return resource(url, await request('selection'))
    throw Error('未找到资源')
  })
  // One editor implementation for the default Studio and each independent
  // video tab. The Studio file viewer can only access its original binding.
  function studioResource(name, path, handler) {
    mcp.registerResource(name, template(path), json, handler)
    if (!boundId)
      mcp.registerResource('Video ' + name, template('video/{project}/' + path), json, (url, params) =>
        inVideoProject(params.project, () => handler(url, params), true)
      )
  }
  studioResource('Studio clean frame', 'studio/frame/{stamp}/{frame}', async (url, { stamp, frame }) => {
    const ctx = await studio()
    if (stamp !== ctx.p.id + '-v' + ctx.p.version) throw Error('请刷新工程')
    return resource(url, await cleanFrame(ctx, Number(frame)))
  })
  studioResource(
    'Studio composite still',
    'studio/still/{stamp}/{frame}',
    async (url, { stamp, frame }) => {
      const ctx = await studio()
      if (
        (boundId && ctx.p.id !== boundId) ||
        stamp !== ctx.p.id + '-v' + ctx.p.version ||
        !/^\d+$/.test(frame)
      )
        throw Error('请刷新工程')
      return resource(url, await still(ctx, Number(frame)))
    }
  )
  studioResource('Studio timeline', 'studio/{name}', async (url, { name, project }) => {
    if (name === 'status') return resource(url, await studioProgress())
    if (name === 'selection') return resource(url, await studioSelection())
    if (name !== 'state') throw Error('未找到资源')
    const ctx = await studio()
    const { p, state } = ctx
    const status = await studioProgress(p.id, ctx)
    return resource(url, {
      ...state,
      labAvailable: !boundId && !project && existsSync(join(root, 'start.json')),
      activity: status,
      undo: status.undo,
      redo: status.redo,
      at: status.at,
      changed: status.changed,
      stamp: p.id + '-v' + p.version,
    })
  })
  studioResource('Studio changes', 'studio/changed/{stamp}', async (url, { stamp }) => {
    const { p } = await studio()
    return resource(url, stamp !== p.id + '-v' + p.version)
  })
  studioResource(
    'Studio media',
    'studio/media/{stamp}/{file}/{index}',
    async (url, { stamp, file, index }) => {
      const current = await studio()
      if ((boundId && boundId !== current.p.id) || !stamp.startsWith(current.p.id + '-v'))
        throw Error('请刷新工程')
      return resource(url, await preview(decodeURIComponent(file), Number(index), current))
    }
  )
  if (!boundId) {
    mcp.registerResource('Lab changes', template('changed/{stamp}'), json, async (url, { stamp }) =>
      resource(url, stamp !== (await state()).stamp)
    )
    mcp.registerResource(
      'Lab preview',
      template('media/{file}/{index}'),
      json,
      async (url, { file, index }) => resource(url, await preview(decodeURIComponent(file), Number(index)))
    )
  }
  mcp.registerTool(
    'cocut_lab_editor',
    {
      description: 'Handle user interactions in the CoCut Lab editor.',
      inputSchema: {
        route: z.enum([
          'action',
          'export',
          'upload',
          'studio-focus',
          'studio-undo',
          'studio-redo',
          'studio-manual',
          'studio-export',
        ]),
        body: z.record(z.string(), z.unknown()),
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    async ({ route, body }) =>
      inVideoProject(!boundId && route.startsWith('studio-') ? body.project : undefined, async () => {
        if (
          boundId &&
          (body.project !== boundId ||
            !['studio-focus', 'studio-undo', 'studio-redo', 'studio-manual', 'studio-export'].includes(
              route
            ))
        )
          throw Error('仅支持当前 Studio 工程')
        const result =
          route === 'studio-export'
            ? await startExport(body)
            : route === 'studio-manual'
              ? await submitManual(body)
              : route === 'studio-undo' || route === 'studio-redo'
                ? await commitStudio(body, route.slice(7))
                : route === 'studio-focus'
                  ? await studioFocus(body)
                  : route === 'upload'
                    ? await upload(
                        z
                          .object({
                            token: z.string().uuid().optional(),
                            at: z.number().int().nonnegative(),
                            name: z.string().max(512),
                            type: z.string().max(128),
                            data: z.string().max(262144),
                            done: z.boolean(),
                          })
                          .parse(body)
                      )
                    : await request(route, body)
        return { content: [{ type: 'text', text: JSON.stringify(result) }] }
      })
  )
}
