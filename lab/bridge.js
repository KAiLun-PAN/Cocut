import { readFileSync } from 'node:fs'
import { join } from 'node:path'
export const root = process.env.COCUT_LAB || join(import.meta.dirname, '../runs/lab')
export function endpoint() {
  const url = readFileSync(join(root, 'endpoint'), 'utf8').trim()
  if (!/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{36}\/$/.test(url)) throw Error('无效的本地地址')
  return url
}
export async function request(route, body) {
  const url = endpoint()
  const init = body
    ? {
        method: 'POST',
        headers: { 'X-Cocut': '1' },
        body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
      }
    : {}
  const r = await fetch(url + route, { ...init, redirect: 'error' })
  const value = await r.json()
  if (!r.ok) throw Error(value.error)
  return value
}
