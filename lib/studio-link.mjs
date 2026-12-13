// The desktop plugin copies this dependency-free transport into its own package.
// A new Studio process rotates its key. Never copy it into the plugin manifest.
import { readFile, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'

export async function studioTarget(root) {
  return studioRecord(join(root, '.cocut'))
}
export async function studioRecord(directory) {
  const file = join(directory, 'studio.json')
  if ((await realpath(file)) !== file) throw Error('Unsupported Studio link')
  const { url, key } = JSON.parse(await readFile(file, 'utf8'))
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/[a-f0-9]{36}\/$/.test(url) || !/^[a-f0-9]{64}$/.test(key))
    throw Error('Invalid Studio connection')
  return { url, key }
}

export async function studioRpc(root, request, panelOnly = false) {
  const { url, key } = await studioTarget(root)
  const response = await fetch(new URL(panelOnly ? 'mcp?panel=1' : 'mcp', url), {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(95000),
    headers: {
      'X-Cocut': '1',
      'X-Cocut-Producer': key,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify(request),
  })
  if (!response.ok) throw Error('Studio offline')
  if (request.id === undefined) {
    await response.body?.cancel()
    return
  }
  const answer = await response.json()
  if (answer.id !== request.id || answer.jsonrpc !== '2.0') throw Error('Unknown Studio response')
  return answer
}

export async function relay(root, request, send, panelOnly) {
  try {
    const reply = await studioRpc(root, request, panelOnly)
    if (reply) await send(reply)
  } catch {
    if (request.id !== undefined)
      await send({
        jsonrpc: '2.0',
        id: request.id,
        error: {
          code: -32000,
          message: 'Start Cocut Studio in the registered media directory and reconnect.',
        },
      })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = await realpath(process.argv[2])
  const send = (value) => process.stdout.write(JSON.stringify(value) + '\n')
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
  input.on('line', (line) => {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return
    }
    if (message?.jsonrpc !== '2.0' || typeof message.method !== 'string') return
    void relay(root, message, send, process.argv[3] === '--panel')
  })
}
