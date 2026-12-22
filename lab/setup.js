// Bootstrap with the same Studio media bin, analysis and versioned publisher
// as a real edit. Never render into the package or overwrite a user's source.
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { Library } from '../lib/library.js'
import { sample } from '../lib/options.js'
import { createProject, publish } from '../lib/project.js'
import { populateSample } from '../lib/sample-bin.js'
import { bind, binding, studio } from './studio.js'

async function firstLight(folder) {
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const root = await realpath(folder)
  const marker = join(root, '.cocut-lab-demo.json')
  const location = (id) => join(root, 'first-light-' + id, '.cocut', id)
  try {
    const { id } = JSON.parse(await readFile(marker, 'utf8'))
    if (typeof id !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id))
      throw Error('示例工程记录无效，请用 --dir 指定其他目录')
    return { directory: location(id), created: false }
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }

  const id = randomUUID()
  const mediaRoot = join(root, 'first-light-' + id)
  const dir = location(id)
  const source = await sample()
  const path = join(mediaRoot, 'first-light.mp4')
  await mkdir(mediaRoot, { mode: 0o700 })
  const controller = new AbortController()
  const library = new Library({
    id,
    dir,
    mediaRoot,
    root: join(mediaRoot, '.cocut'),
    signal: controller.signal,
    source,
    notify() {},
  })
  let ready = false
  try {
    await copyFile(source.path, path, constants.COPYFILE_EXCL)
    source.path = path
    source.options = { ...source.options, style: 'captions', music: 'off' }
    const p = await createProject({ ...source, dir, library, signal: controller.signal })
    p.library = library
    const layers = await populateSample({ p, source, library })
    await publish(p, { ...source.options, layers })
    const checked = await studio(dir)
    if (!checked.p.clips.some((c) => c.type === 'caption')) throw Error('示例字幕缺失')
    await writeFile(marker, JSON.stringify({ id }), { flag: 'wx', mode: 0o600 })
    ready = true
    return { directory: dir, created: true }
  } finally {
    controller.abort()
    library.close()
    // This UUID directory was created exclusively by this call.
    if (!ready) await rm(mediaRoot, { recursive: true, force: true, maxRetries: 3 })
  }
}

export async function setup(args = []) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { demo: { type: 'boolean' }, project: { type: 'string' }, dir: { type: 'string' } },
  })
  const explicit = values.project ?? positionals[0]
  const demo = values.demo || values.dir !== undefined
  if (
    positionals.length > 1 ||
    (values.project !== undefined && positionals.length) ||
    (explicit !== undefined && (!explicit || demo)) ||
    values.dir === ''
  )
    throw Error('请选择 --demo [--dir 示例目录] 或 --project <素材目录>/.cocut/<工程ID>')
  const active = await binding()
  if ((demo || explicit) && (process.env.COCUT_STUDIO_PROJECT || process.env.COCUT_LAB))
    throw Error('环境变量已指定工程，请先清除 COCUT_STUDIO_PROJECT 和 COCUT_LAB 后再切换')
  if (!active && process.env.COCUT_LAB) throw Error('COCUT_LAB 已绑定编辑副本，请先取消该设置')
  const reuse = !demo && !explicit && active
  const sampleProject = !explicit && !reuse
  const { directory, created } = sampleProject
    ? await firstLight(resolve(values.dir || join(homedir(), '.cocut', 'lab-demo')))
    : { directory: explicit || active, created: false }
  const { p, dir } = reuse ? await studio(directory) : await bind(directory)
  const isDemo = basename(dirname(dirname(dir))) === 'first-light-' + p.id
  return { directory: dir, project: p.id, version: p.version, demo: isDemo, created }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(await setup(process.argv.slice(2)), null, 2))
  } catch (e) {
    console.error(e.message)
    process.exitCode = 1
  }
}
