import { uploadStudioMedia, upload } from './import-media.js'
import { sceneFromPage } from './scene-store.js'
import { startExport, studioProgress } from './export.js'
import { commitStudio, submitManual } from './writeback.js'
import { studio, binding, studioFocus, studioSelection, home } from './studio.js'
import { recordPanel } from './attach.js'
import { ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { request, root } from './bridge.js'
import { createNative } from './native.js'
import { still } from './still.js'
import { cleanFrame } from './clean-frame.js'
import { preview } from './preview.js'
import { inVideoProject } from './video-result.js'

export async function appHtml(createTransport = createNative, boundId = null) {
  const web = (name) => readFile(join(import.meta.dirname, 'web', name), 'utf8')
  const html = await web('index.html')
  const styles = ['style.css', 'caption.css', 'drag.css', 'v2.css']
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
        'crew.js',
        'caption.js',
        'zoom.js',
        'player.js',
        'scene.js',
        'scene-render.js',
        'v2.js',
        'drop-media.js',
        'controls.js',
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
    .replace('<link rel="stylesheet" href="v2.css" />', '')
    .replace('<link rel="stylesheet" href="drag.css" />', '')
    .replace('<link rel="stylesheet" href="style.css" />', () => '<style>' + css + '</style>')
    .replace(
      '<script type="module" src="app.js"></script>',
      () => '<script>' + script.replace(/<\/script/gi, '<\\/script') + '</script>'
    )
}
function resource(url, value) {
  return { contents: [{ uri: url.href, mimeType: 'application/json', text: JSON.stringify(value) }] }
}
export function registerEditor(mcp, ensureLab, boundId = null) {
  // The view reads the same data two ways: as resources where the host lets
  // a view read them (Codex), and through cocut_lab_editor's read route where
  // a view may only call tools (Claude desktop and other MCP Apps hosts).
  const base = 'cocut-lab://editor/'
  const routes = []
  const share = (name, path, meta, handler) => {
    const keys = []
    const shape = path.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{(\w+)\}/g, (_, key) => {
      keys.push(key)
      return '([^/]+)'
    })
    routes.push({ match: new RegExp('^' + shape + '$'), keys, handler })
    mcp.registerResource(name, new ResourceTemplate(base + path, { list: undefined }), meta, handler)
  }
  async function readPath(path) {
    if (typeof path !== 'string' || path.length > 2048 || /[?#\s]/.test(path)) throw Error('未找到资源')
    for (const { match, keys, handler } of routes) {
      const found = match.exec(path)
      if (!found) continue
      const params = Object.fromEntries(keys.map((key, i) => [key, found[i + 1]]))
      return (await handler(new URL(base + path), params)).contents[0].text
    }
    throw Error('未找到资源')
  }
  // A host that carries a view's calls slowly gets several answers in one.
  async function readPaths({ path, paths }) {
    if (paths === undefined) return readPath(path)
    if (!Array.isArray(paths) || !paths.length || paths.length > 32) throw Error('未找到资源')
    const rows = await Promise.all(
      paths.map((item) =>
        readPath(item).then(
          (text) => ({ text }),
          (e) => ({ error: e.message })
        )
      )
    )
    return JSON.stringify(rows)
  }
  const json = { mimeType: 'application/json' }
  const state = async () => {
    const s = await request('state')
    return { ...s, stamp: createHash('sha256').update(JSON.stringify(s)).digest('hex') }
  }
  share('CoCut state', '{name}', json, async (url, { name }) => {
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
    share(name, path, json, handler)
    if (!boundId)
      share('Video ' + name, 'video/{project}/' + path, json, (url, params) =>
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
    share('CoCut changes', 'changed/{stamp}', json, async (url, { stamp }) =>
      resource(url, stamp !== (await state()).stamp)
    )
    share('CoCut preview', 'media/{file}/{index}', json, async (url, { file, index }) =>
      resource(url, await preview(decodeURIComponent(file), Number(index)))
    )
  }
  const chunk = z.object({
    token: z.string().uuid().optional(),
    at: z.number().int().nonnegative(),
    name: z.string().max(512),
    type: z.string().max(128),
    data: z.string().max(262144),
    done: z.boolean(),
  })
  const commands = {
    'studio-focus': studioFocus,
    'studio-undo': (body) => commitStudio(body, 'undo'),
    'studio-redo': (body) => commitStudio(body, 'redo'),
    'studio-manual': submitManual,
    'studio-export': startExport,
    'studio-scene': sceneFromPage,
    'studio-upload': uploadStudioMedia,
    'studio-trace': (body) => recordPanel(home, body),
  }
  mcp.registerTool(
    'cocut_lab_editor',
    {
      description:
        "The CoCut panel's own channel: reads timeline data for display (route read) and saves what the user does in the panel.",
      inputSchema: {
        route: z.enum(['read', 'action', 'export', 'upload', ...Object.keys(commands)]),
        body: z.record(z.string(), z.unknown()),
      },
      _meta: { ui: { visibility: ['app'] } },
    },
    async ({ route, body }) =>
      route === 'read'
        ? { content: [{ type: 'text', text: await readPaths(body) }] }
        : inVideoProject(!boundId && route.startsWith('studio-') ? body.project : undefined, async () => {
            if (boundId && (body.project !== boundId || !route.startsWith('studio-')))
              throw Error('仅支持当前 Studio 工程')
            const result = commands[route]
              ? await commands[route](body)
              : route === 'upload'
                ? await upload(chunk.parse(body))
                : await request(route, body)
            return { content: [{ type: 'text', text: JSON.stringify(result) }] }
          })
  )
}
