#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { editSchema, sample, subtitleFile, transcribe } from '../lib/options.js'
import { createProject, publish } from '../lib/project.js'
import { modelTeam } from '../lib/team.js'
import { studio } from '../lib/studio.js'

const help = `可剪 Cocut · local video editor
  cocut studio [input.mp4] [--resume project-uuid] [--srt subtitles.srt] [--port 0] [--asr]
  cocut demo [--out directory] [--agents team|solo --brief "..."]
  cocut cut input.mp4 [--srt file.srt | --asr] [--dedupe] [--burn] [--script script.txt]
                     [--pace gentle|balanced|tight] [--threshold -38]
                     [--mode speech|montage|manual] [--target seconds]
                     [--plan options.json] [--out directory] [--serial]
                     [--agents team|solo] [--brief "..."]
  cocut mcp --root media-directory [--asr]
  cocut install codex|claude --root media-directory [--asr] [--dry-run]
  cocut asset begin|progress|finish|fail|add|list|timeline|place [--name ... --asset id --code file --file file --progress 50 --out .cocut]
  cocut selected [--out .cocut]
  cocut hook [--out .cocut]
  cocut doctor
Model mode uses a local chat completions server only. See README for environment variables.
--asr uses uv and faster-whisper, with an optional first-run model download.
Each export creates a new subdirectory. Originals stay unchanged.`
const string = { type: 'string' },
  bool = { type: 'boolean' }
async function main() {
  const {
    positionals: [command = 'studio', file, ...rest],
    values: v,
  } = parseArgs({
    allowPositionals: true,
    options: {
      root: string,
      resume: string,
      asset: string,
      name: string,
      file: string,
      code: string,
      progress: string,
      generation: string,
      project: string,
      message: string,
      'no-watch': bool,
      out: string,
      srt: string,
      script: string,
      pace: string,
      threshold: string,
      mode: string,
      target: string,
      plan: string,
      agents: string,
      brief: string,
      port: string,
      help: { type: 'boolean', short: 'h' },
      'dry-run': bool,
      dedupe: bool,
      burn: bool,
      serial: bool,
      asr: bool,
    },
  })
  if (v.help || command === 'help') {
    console.log(help)
    return
  }
  if (rest.length) throw Error('Too many arguments')
  if (['asset', 'selected', 'hook'].includes(command)) {
    const { producer } = await import('../lib/producer.js')
    const response = await producer(command, file, v)
    if (response !== undefined) console.log(JSON.stringify(response, null, 2))
    return
  }
  if (command === 'doctor') {
    const { ff, probe } = await import('../lib/media.js')
    for (const bin of [ff, probe]) {
      const r = spawnSync(bin, ['-version'], { encoding: 'utf8' })
      if (r.status !== 0) throw Error(bin + ' unavailable')
      console.log(r.stdout.split('\n')[0])
    }
    console.log(
      'Node ' +
        process.version +
        ' · uv ' +
        (spawnSync('uv', ['--version']).status === 0 ? 'available' : 'optional, not found')
    )
    return
  }
  if (command === 'mcp') {
    const { runMcp } = await import('../lib/mcp.js')
    return runMcp(v.root, v.asr)
  }
  if (command === 'install') {
    if (!v.root || !['codex', 'claude'].includes(file))
      throw Error('Specify install codex|claude --root /path/to/footage')
    const args = [
      'mcp',
      'add',
      ...(file === 'claude' ? ['--transport', 'stdio', '--scope', 'local'] : []),
      'cocut',
      '--',
      process.execPath,
      fileURLToPath(import.meta.url),
      'mcp',
      '--root',
      resolve(v.root),
      ...(v.asr ? ['--asr'] : []),
    ]
    if (v['dry-run']) {
      console.log(JSON.stringify([file, ...args]))
      return
    }
    const { stat } = await import('node:fs/promises')
    if (!(await stat(resolve(v.root))).isDirectory()) throw Error('Expected media directory')
    const exec = (a, stdio = 'pipe') => spawnSync(file, a, { stdio, windowsHide: true })
    const current = exec(['mcp', 'get', 'cocut'])
    if (current.error) throw current.error
    if (current.status === 0) throw Error('cocut already registered. Inspect it before replacing.')
    const r = exec(args, 'inherit')
    if (r.error || r.status !== 0 || exec(['mcp', 'get', 'cocut']).status !== 0)
      throw r.error || Error('Could not verify MCP registration')
    console.log('Registered cocut. Restart your agent and call swarm_open with demo=true.')
    return
  }
  if (
    !['cut', 'demo', 'studio'].includes(command) ||
    (command === 'cut' && !file) ||
    (command === 'demo' && file)
  )
    throw Error(help)
  if (v.resume && command !== 'studio') throw Error('--resume requires studio')
  if (v.srt && v.asr && file) throw Error('Choose SRT or ASR')
  if (v.agents && !['team', 'solo'].includes(v.agents)) throw Error('Use --agents team or solo')
  if (v.brief && !v.agents) throw Error('--brief requires --agents team or solo')
  const threshold = Number(v.threshold ?? -38)
  if (!Number.isFinite(threshold) || threshold < -85 || threshold > -10)
    throw Error('Choose a threshold between -85 and -10 dB')
  const source = file
    ? {
        path: resolve(file),
        subtitle: v.srt ? await subtitleFile(v.srt) : '',
        transcribe: v.asr ? transcribe : null,
        options: {},
      }
    : await sample()
  if (v.script) {
    if (!file || (!v.asr && !v.srt)) throw Error('--script requires a video with --srt or --asr')
    source.script = await subtitleFile(v.script)
  }
  const options = { ...source.options, ...(v.plan ? JSON.parse(await readFile(v.plan, 'utf8')) : {}) }
  for (const key of ['mode', 'pace', 'dedupe', 'burn', 'target'])
    if (v[key] != null) options[key] = key === 'target' ? Number(v[key]) : v[key]
  if (options.mode === 'montage' && source.demo) {
    source.subtitle = ''
    options.dedupe = false
    options.burn = false
  }
  source.options = editSchema.parse(options)
  source.threshold = threshold
  source.serial = v.serial
  if (v.agents) source.agents = { mode: v.agents, brief: v.brief }
  const root = resolve(v.out || '.cocut')
  await mkdir(root, { recursive: true })
  if (command === 'studio') {
    source.extras = source.demo && !v.agents && !v.plan && (!options.mode || options.mode === 'speech')
    const app = await studio({
      root,
      resume: v.resume,
      mediaRoot: v.root || process.cwd(),
      producer: true,
      port: Number(v.port || 0),
      allowAsr: !!v.asr,
      initial: v.resume && !file ? undefined : source,
    })
    console.log('Project  ' + app.active.id)
    app.active.done.then(() => {
      if (app.active.error) console.error(app.active.error)
    })
    console.log('可剪 Cocut Studio  ' + app.url + '\nOutput  ' + root + '\nCtrl+C to stop')
    process.once('SIGINT', app.close)
    process.once('SIGTERM', app.close)
    return
  }
  const dir = await mkdtemp(join(root, 'edit-'))
  const controller = new AbortController()
  process.once('SIGINT', () => controller.abort())
  const p = await createProject({
    ...source,
    dir,
    signal: controller.signal,
    onEvent: (e) => {
      if (['start', 'finish', 'proposal', 'warn', 'verified'].includes(e.action))
        console.error(e.role + ' · ' + e.label)
    },
  })
  const team = v.agents ? await modelTeam(p, { ...source.agents, options }) : null
  const result = await publish(p, team?.options || options)
  console.log(
    JSON.stringify(
      {
        mp4: join(result.dir, 'cut.mp4'),
        duration: p.edit.duration,
        frames: p.edit.frames,
        segments: p.edit.spans.length,
        captions: p.edit.captions.length,
        modelRequests: team?.results.length || 0,
        failedRoles: team?.results.filter((r) => r.error).map((r) => r.role) || [],
      },
      null,
      2
    )
  )
}
main().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
