// Install only in a requested project. Do not edit user-wide config or trust.
// Pin scripts by content so a code or scope change changes the reviewed command.
import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath, stat, writeFile, lstat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { atomicJson } from './library.js'

const digest = (data) => createHash('sha256').update(data).digest('hex').slice(0, 24)
const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'"
async function regular(path, isDir = false) {
  try {
    const info = await lstat(path)
    if (isDir ? !info.isDirectory() : !info.isFile()) throw Error('Expected local configuration at ' + path)
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}
export async function configureFollow({
  workspace,
  directory,
  host = 'codex',
  dryRun = false,
  remove = false,
}) {
  if (!workspace?.trim()) throw Error('Specify --workspace for this project only')
  if (!['codex', 'claude'].includes(host)) throw Error('Choose codex or claude for --host')
  workspace = await realpath(workspace)
  if (!(await stat(workspace)).isDirectory()) throw Error('Expected workspace directory')
  const dir = join(workspace, '.' + host)
  const file = join(dir, host === 'codex' ? 'hooks.json' : 'settings.local.json')
  await regular(dir, true)
  const prior = (await regular(file)) ? await readFile(file, 'utf8') : null
  const config = prior === null ? {} : JSON.parse(prior)
  if (!config || Array.isArray(config) || typeof config !== 'object')
    throw Error('Expected a settings object')
  config.hooks ??= {}
  const rows = config.hooks.UserPromptSubmit ?? []
  if (!Array.isArray(rows) || Array.isArray(config.hooks) || typeof config.hooks !== 'object')
    throw Error('Unexpected hooks format, leaving settings unchanged.')
  const key = digest(workspace)
  const marker = 'cocut-follow-' + key + '-'
  const owned = (x) =>
    x?.hooks?.length === 1 &&
    x.hooks[0].type === 'command' &&
    typeof x.hooks[0].command === 'string' &&
    x.hooks[0].command.includes(marker) &&
    /selection-hook\.mjs['"]$/.test(x.hooks[0].command)
  const keep = rows.filter((x) => !owned(x))
  const result = { host, workspace, file, remove, dryRun }
  if (remove && rows.length === keep.length) return { ...result, changed: false }
  if (!remove) {
    if (!directory) throw Error('Specify --out for the Studio output directory')
    const scope = JSON.stringify({ workspace, directory: resolve(directory) })
    const scripts = await Promise.all(
      ['selection-hook.mjs', 'studio-link.mjs'].map(async (name) => [
        name,
        await readFile(new URL('./' + name, import.meta.url), 'utf8'),
      ])
    )
    scripts.push(['selection-config.json', scope])
    const target = join(
      resolve(process.env.COCUT_HOME || join(homedir(), '.cocut')),
      'hooks',
      marker + digest(JSON.stringify(scripts))
    )
    const entry = join(target, 'selection-hook.mjs')
    if (/[\r\n]/.test(process.execPath + entry)) throw Error('Invalid command path')
    const args = [process.execPath, entry].map(quote).join(' ')
    const command =
      process.platform === 'win32'
        ? '& ' + [process.execPath, entry].map((s) => "'" + s.replaceAll("'", "''") + "'").join(' ')
        : args
    keep.push({ hooks: [{ type: 'command', command, timeout: 2 }] })
    if (!dryRun) {
      await mkdir(target, { recursive: true, mode: 0o700 })
      if ((await realpath(target)) !== target) throw Error('Choose a local hook directory')
      for (const [name, body] of scripts) {
        const path = join(target, name)
        if (!(await regular(path))) await writeFile(path, body, { flag: 'wx', mode: 0o600 })
        else if ((await readFile(path, 'utf8')) !== body)
          throw Error('Hook copy changed. Verify the local installation.')
      }
    }
  }
  if (keep.length) config.hooks.UserPromptSubmit = keep
  else delete config.hooks.UserPromptSubmit
  const changed = prior === null || JSON.stringify(JSON.parse(prior)) !== JSON.stringify(config)
  if (!dryRun && changed) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const latest = (await regular(file)) ? await readFile(file, 'utf8') : null
    if (latest !== prior) throw Error('Settings changed during setup, try again.')
    await atomicJson(file, config)
  }
  return { ...result, changed }
}
