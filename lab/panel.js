import { binding, studio, studioSelection } from './studio.js'
import { ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js'
import { appHtml, registerEditor } from './editor.js'
import { inVideoProject, launchVideo, videoRoute } from './video-result.js'
import { z } from 'zod'
import { references } from './web/references.js'
import { rm, mkdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
import { request, root } from './bridge.js'

const uri = 'ui://cocut-lab/panel-091.html'
export const resultUri = 'ui://cocut-lab/result-091.html'
const mimeType = 'text/html;profile=mcp-app'
const here = import.meta.dirname

// Connect only to this installation's Lab. Never start a second writer for an
// existing project while another MCP host is opening it.
async function online() {
  try {
    await request('state')
    return true
  } catch (e) {
    if (e.code !== 'ENOENT' && e.cause?.code !== 'ECONNREFUSED') throw e
    return false
  }
}
export async function ensureLab() {
  if (await online()) return
  await stat(join(root, 'start.json'))
  const lock = join(root, '.starting')
  for (let i = 0; i < 60; i++) {
    try {
      await mkdir(lock)
      break
    } catch (e) {
      if (e.code !== 'EEXIST' || i === 59) throw Error('请检查本机 CoCut Lab 启动状态')
      await wait(100)
      if (await online()) return
    }
  }
  try {
    if (await online()) return
    const child = spawn(process.execPath, [join(here, 'server.js'), root], {
      cwd: join(here, '..'),
      detached: true,
      stdio: 'ignore',
    })
    child.unref()
    for (let i = 0; i < 60; i++) {
      await wait(100)
      if (await online()) return
      if (child.exitCode !== null) break
    }
    throw Error('无法启动 CoCut Lab')
  } finally {
    await rm(lock, { recursive: true, force: true })
  }
}
export function registerLabPanel(mcp) {
  registerEditor(mcp, ensureLab)
  mcp.registerResource(
    'CoCut Lab selection',
    new ResourceTemplate('cocut://projects/{project}/selection', { list: undefined }),
    { mimeType: 'application/json' },
    async (url, { project }) =>
      inVideoProject(project, async () => {
        const s =
          (await binding()) && project === (await studio()).p.id
            ? await studioSelection()
            : await request('selection')
        if (s.project && s.project !== project) throw Error('工程不匹配')
        return {
          contents: [
            {
              uri: url.href,
              mimeType: 'application/json',
              text: JSON.stringify({
                project,
                selectionId: s.selectionId,
                live: !!(s.frame || s.items.length),
                references: references(s).map((b) => JSON.parse(b.text).cocut),
              }),
            },
          ],
        }
      })
  )
  const launch = async ({ path } = {}) => {
    if (path) return launchVideo({ project: path.slice('/video/'.length) })
    const linked = await binding()
    if (!linked) await ensureLab()
    const { p } = linked ? await studio() : await request('state')
    return {
      content: [{ type: 'text', text: 'CoCut Lab' }],
      structuredContent: { project: p.id },
      _meta: { 'cocut/default': true },
    }
  }
  for (const type of ['thread', 'global']) {
    mcp.registerTool(
      'cocut_lab_' + (type === 'thread' ? 'panel' : 'open'),
      {
        title: 'CoCut Lab',
        description: 'Open the local CoCut Lab timeline with native selection references.',
        inputSchema: type === 'global' ? { path: videoRoute.optional() } : {},
        _meta: {
          ui: type === 'thread' ? { resourceUri: uri, visibility: ['app'] } : { resourceUri: resultUri },
          'openai/ui': { entrypoints: [{ type }] },
        },
      },
      launch
    )
  }
  // A local launcher for the installed Lab, not a project import. The host
  // supplies an opaque handle. Never use a file name or content as a path.
  mcp.registerTool(
    'cocut_lab_shortcut',
    {
      title: 'CoCut Lab',
      description: 'Open the installed CoCut Lab in this conversation.',
      inputSchema: {
        file: z.object({
          name: z.string().regex(/^[^/\\\x00-\x1f]+\.cocutlab$/i),
          resourceUri: z.string().min(1),
        }),
      },
      _meta: {
        ui: { resourceUri: uri, visibility: ['app'] },
        'openai/ui': { entrypoints: [{ type: 'file', extensions: ['.cocutlab'] }] },
      },
    },
    launch
  )
  const view = async (url) => {
    return {
      contents: [
        {
          uri: url.href,
          mimeType,
          text: await appHtml(
            undefined,
            url.href === resultUri || url.href === 'ui://cocut-lab/result-090.html' ? 'launch' : null
          ),
          _meta: {
            ui: { csp: { resourceDomains: ['blob:'] } },
            'openai/ui': { availableDisplayModes: ['fullscreen'], preferredDisplayMode: 'fullscreen' },
          },
        },
      ],
    }
  }
  mcp.registerResource('CoCut Lab', uri, { mimeType }, view)
  mcp.registerResource('CoCut Lab video', resultUri, { mimeType }, view)
  mcp.registerResource(
    'CoCut Lab cached video',
    new ResourceTemplate('ui://cocut-lab/result-{version}.html', { list: undefined }),
    { mimeType },
    async (url, { version }) => {
      if (version !== '090') throw Error('请刷新插件列表')
      return view(url)
    }
  )
  // A still-open client can retain the tool descriptor from a previous build.
  mcp.registerResource(
    'CoCut Lab cached entry',
    new ResourceTemplate('ui://cocut-lab/panel-{version}.html', { list: undefined }),
    { mimeType },
    async (url, { version }) => {
      if (!/^(?:05[0-9]|06[0-9]|070|071|080|090)$/.test(version)) throw Error('请刷新插件列表')
      return view(url)
    }
  )
}
