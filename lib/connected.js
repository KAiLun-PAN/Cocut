import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { createMcp } from './mcp.js'
import { readJSON, under } from './library.js'

// A single living Studio owns the library, pending patches and render lock.
// Only transport state is per request. Disconnecting a host must not close it.
export async function handleStudioRequest(req, res, body, app, root, allowAsr) {
  const server = createMcp(app, root, allowAsr)
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  res.once('close', () => server.close().catch(() => {}))
  await server.connect(transport)
  await transport.handleRequest(req, res, body)
}

async function endpoint(root) {
  const record = join(root, '.cocut', 'studio.json')
  if ((await under(root, record)) !== record) throw Error('Unsupported Studio link')
  const { url, key } = await readJSON(record)
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/[a-f0-9]{36}\/$/.test(url) || !/^[a-f0-9]{64}$/.test(key))
    throw Error('Invalid Studio connection')
  return { url: new URL('mcp', url), key }
}

// The CLI stores only --root in host settings. Read the current local endpoint
// for each call, so restarts rotate the key without editing the user's config.
export async function connectStudio(mediaRoot) {
  if (!mediaRoot) throw Error('Specify the active Studio --root')
  const root = await realpath(mediaRoot)
  const stdio = new StdioServerTransport()
  stdio.onmessage = async (message) => {
    try {
      const { url, key } = await endpoint(root)
      const response = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(95000),
        headers: {
          'X-Cocut': '1',
          'X-Cocut-Producer': key,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(message),
      })
      if (!response.ok) throw Error('Studio offline')
      if (message.id === undefined) {
        await response.body?.cancel()
        return
      }
      const answer = await response.json()
      if (answer.id !== message.id || answer.jsonrpc !== '2.0') throw Error('Unknown Studio response')
      await stdio.send(answer)
    } catch {
      if (message.id !== undefined)
        await stdio.send({
          jsonrpc: '2.0',
          id: message.id,
          error: {
            code: -32000,
            message: 'Start Cocut Studio in the registered media directory and reconnect.',
          },
        })
    }
  }
  await stdio.start()
}
