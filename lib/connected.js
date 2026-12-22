import { realpath } from 'node:fs/promises'
import { relay } from './studio-link.mjs'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { createMcp } from './mcp.js'

// A single living Studio owns the library, pending patches and render lock.
// Only transport state is per request. Disconnecting a host must not close it.
export async function handleStudioRequest(req, res, body, app, root, allowAsr, panelOnly = false) {
  if (process.env.COCUT_LAB_PANEL === '1' && (panelOnly || body?.params?.name === 'swarm_selection')) {
    const { studioPanel } = await import('../lab/studio-panel.js')
    const panel = await studioPanel(app)
    if (panel) app = Object.assign(Object.create(app), { labPanel: panel })
  }
  const server = createMcp(app, root, allowAsr, panelOnly)
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  res.once('close', () => server.close().catch(() => {}))
  await server.connect(transport)
  await transport.handleRequest(req, res, body)
}

// The CLI stores only --root in host settings. Read the current local endpoint
// for each call, so restarts rotate the key without editing the user's config.
export async function connectStudio(mediaRoot) {
  if (!mediaRoot) throw Error('Specify the active Studio --root')
  const root = await realpath(mediaRoot)
  const stdio = new StdioServerTransport()
  stdio.onmessage = (message) => relay(root, message, (reply) => stdio.send(reply))
  await stdio.start()
}
