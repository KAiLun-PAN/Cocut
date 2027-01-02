import { binding, studio, studioSelection } from './studio.js'
import { ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js'
import { appHtml, registerEditor } from './editor.js'
import { inVideoProject, launchVideo, videoRoute } from './video-result.js'
import { z } from 'zod'
import { references } from './web/references.js'
import { rm, mkdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { spawn } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
import { request, root } from './bridge.js'

// These name the launch protocol, not the plugin release. Desktop can pair
// a fresh descriptor with an existing conversation's 0.9.3+ server.
// A host may keep the page it fetched for an address. Raise the number
// whenever the page changes, together with `build` in native.js.
const uri = 'ui://cocut-lab/panel-097.html'
export const resultUri = 'ui://cocut-lab/result-097.html'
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
      if (e.code !== 'EEXIST' || i === 59) throw Error('请检查本机 CoCut 启动状态')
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
    throw Error('无法启动 CoCut')
  } finally {
    await rm(lock, { recursive: true, force: true })
  }
}
// Doubao starts its connectors with variables of its own. Its metadata keys
// replace Codex's: it merges both sets and refuses a view whose display
// modes disagree.
export const startedByDoubao = (env = process.env) =>
  env.COCUT_HOST === 'doubao' ||
  /^com\.bot\.pc\.doubao(?:\.|$)/.test(env.__CFBundleIdentifier || '') ||
  Object.keys(env).some((key) => key.startsWith('DOUBAO_'))
export async function registerLabPanel(mcp) {
  const doubao = startedByDoubao()
  const entry = (type) =>
    doubao
      ? {
          'doubao/ui': { entrypoints: [{ type }], preferredModelDisplayMode: 'fullscreen' },
          'doubao/entrypoint-platforms': ['desktop'],
        }
      : { 'openai/ui': { entrypoints: [{ type }] } }
  // Capture both documents with the same modules as this server. Rereading
  // web/ after an in-place update mixes a new entry point with an old bundler.
  // Only the UI is cached. Each launch still reads the live project.
  const [panelHtml, resultHtml] = await Promise.all([appHtml(), appHtml(undefined, 'launch')])
  registerEditor(mcp, ensureLab)
  mcp.registerResource(
    'CoCut selection',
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
                live: !!(s.asset || s.frame || s.items.length),
                references: references(s).map((b) => JSON.parse(b.text).cocut),
              }),
            },
          ],
        }
      })
  )
  // When the panel was asked for. A view redrawn later from the
  // conversation's history can tell it is not the one just opened.
  const stamped = (result) => {
    result.structuredContent = { ...result.structuredContent, requestedAt: Date.now() }
    return result
  }
  const launch = async (args) => stamped(await open(args))
  const open = async ({ path } = {}) => {
    const linked = await binding()
    const id = path?.slice('/video/'.length)
    // The default Studio project has an ordinary ID and opens without a path.
    if (id && !(linked && basename(linked) === id)) {
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-8/.test(id))
        throw Error(
          '对话内面板只能打开默认工程和用本地视频创建的工程。这个工程请用 cocut_lab_link 返回的链接打开'
        )
      return launchVideo({ project: id })
    }
    if (!linked) await ensureLab()
    const { p } = linked ? await studio() : await request('state')
    return {
      content: [{ type: 'text', text: 'CoCut' }],
      structuredContent: { project: p.id, defaultProject: true },
      _meta: { 'cocut/default': true },
    }
  }
  for (const type of ['thread', 'global']) {
    mcp.registerTool(
      'cocut_lab_' + (type === 'thread' ? 'panel' : 'open'),
      {
        title: 'CoCut',
        description:
          'Show CoCut as a panel of this conversation. The default way to open the editor in Codex and Doubao: each pick then appears in the message box as a reference. Pass path "/video/<project>" for a project made from a local video, nothing for the default project. When this conversation has a local video, open that one, never the default sample. In the Claude desktop app open the launchUrl from cocut_lab_link in the Browser pane instead, unless the user asks for the in-conversation panel.',
        inputSchema: type === 'global' ? { path: videoRoute.optional() } : {},
        _meta: {
          ui: type === 'thread' ? { resourceUri: uri, visibility: ['app'] } : { resourceUri: resultUri },
          ...(doubao ? { 'ui/resourceUri': type === 'thread' ? uri : resultUri } : {}),
          ...entry(type),
        },
      },
      launch
    )
  }
  // A local launcher for the installed Lab, not a project import. The host
  // supplies an opaque handle. Never use a file name or content as a path.
  if (!doubao)
    mcp.registerTool(
      'cocut_lab_shortcut',
      {
        title: 'CoCut',
        description: 'Open the installed CoCut in this conversation.',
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
  // The view declares its display modes before it has met the host.
  const hosted = (html) => (doubao ? html.replace('<html', '<html data-cocut-host="doubao"') : html)
  const view = async (url) => {
    return {
      contents: [
        {
          uri: url.href,
          mimeType,
          text: hosted(url.href.startsWith('ui://cocut-lab/result-') ? resultHtml : panelHtml),
          _meta: doubao
            ? {
                ui: { csp: { resourceDomains: ['blob:'] }, permissions: { clipboardWrite: {} } },
                // The card in the conversation expands into Doubao's side pane.
                'doubao/ui': {
                  availableDisplayModes: ['inline', 'fullscreen'],
                  preferredDisplayMode: 'fullscreen',
                  inlineExpansion: 'sidebar',
                  preferredSidebarWidth: 1080,
                },
              }
            : {
                // Hosts with a side pane open the editor there, as Codex does.
                ui: {
                  csp: { resourceDomains: ['blob:'] },
                  availableDisplayModes: ['inline', 'fullscreen'],
                  preferredDisplayMode: 'fullscreen',
                },
                'openai/ui': { availableDisplayModes: ['fullscreen'], preferredDisplayMode: 'fullscreen' },
              },
        },
      ],
    }
  }
  mcp.registerResource('CoCut', uri, { mimeType }, view)
  mcp.registerResource('CoCut video', resultUri, { mimeType }, view)
  mcp.registerResource(
    'CoCut cached video',
    new ResourceTemplate('ui://cocut-lab/result-{version}.html', { list: undefined }),
    { mimeType },
    async (url, { version }) => {
      if (!/^09[0-7]$/.test(version)) throw Error('请刷新插件列表')
      return view(url)
    }
  )
  // A still-open client can retain the tool descriptor from a previous build.
  mcp.registerResource(
    'CoCut cached entry',
    new ResourceTemplate('ui://cocut-lab/panel-{version}.html', { list: undefined }),
    { mimeType },
    async (url, { version }) => {
      if (!/^(?:05[0-9]|06[0-9]|070|071|080|09[0-7])$/.test(version)) throw Error('请刷新插件列表')
      return view(url)
    }
  )
}
