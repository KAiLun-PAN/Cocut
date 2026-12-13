#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { resolve, join } from 'node:path'
import { mkdir, readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { editSchema, sample, subtitleFile, transcribe } from '../lib/options.js'
import { createProject, publish } from '../lib/project.js'
import { modelTeam } from '../lib/team.js'
import { studio } from '../lib/studio.js'

const help = `可剪 Cocut · local video editor
  cocut studio --app [--root media-directory] [--dry-run]
  cocut doctor --app [--root media-directory]
  cocut shortcut --root media-directory [--project project-uuid] [--out directory]
  cocut studio [input.mp4] [--resume project-uuid] [--srt subtitles.srt] [--port 0] [--asr]
  cocut montage first.mp4 second.mp4 [...files] [--target 18] [--music scenic|soul|talk|off]
                     [--aspect auto|landscape|portrait|square] [--out directory]
  cocut studio first.mp4 second.mp4 [...files] [--target 18] [--aspect auto]
  cocut replay project-uuid [--out directory] [--from seconds] [--duration seconds] [--no-sfx]
  cocut demo [--out directory] [--agents team|solo --brief "..."]
  cocut cut input.mp4 [--srt file.srt | --asr] [--dedupe] [--burn] [--script script.txt]
                     [--style plain|captions|studio] [--music off|soul|talk|scenic] [--voice keep|studio]
                     [--no-sfx] [--camera auto|fixed] [--trim] [--script-captions]
                     [--pace gentle|balanced|tight|spoken] [--threshold=-38]
                     [--mode speech|montage|manual] [--target seconds]
                     [--plan options.json] [--out directory] [--serial]
                     [--agents team|solo] [--brief "..."]
  cocut mcp --root media-directory [--asr | --connect | --share]
  cocut install codex --app --root media-directory [--follow-workspace directory] [--dry-run]
  cocut install codex|claude|openclaw|stdio --root media-directory [--asr | --connect] [--dry-run]
    Add --follow-workspace directory to opt into a project hook for Codex or Claude Code.
  cocut asset begin|progress|finish|fail|add|list|timeline|place [--name ... --asset id --code file --file file --progress 50 --out .cocut]
  cocut selected [--out .cocut]
  cocut hook [--out .cocut] [--workspace directory]
  cocut hook install|remove --workspace directory [--out .cocut] [--host codex|claude] [--dry-run]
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
      aspect: string,
      style: string,
      music: string,
      voice: string,
      camera: string,
      'no-sfx': bool,
      trim: bool,
      'script-captions': bool,
      root: string,
      workspace: string,
      host: string,
      'follow-workspace': string,
      resume: string,
      connect: bool,
      share: bool,
      app: bool,
      from: string,
      duration: string,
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
  if (v.workspace !== undefined && command !== 'hook') throw Error('Use --workspace only with cocut hook')
  if (v.share && (command !== 'mcp' || v.connect || v.asr))
    throw Error('Use --share only with cocut mcp --root')
  if (
    v['follow-workspace'] !== undefined &&
    (!(command === 'install' || (command === 'studio' && v.app)) || !v['follow-workspace'].trim())
  )
    throw Error('Choose a workspace directory with install or studio --app')
  if (command === 'shortcut') {
    if (file || !v.root || Object.keys(v).some((key) => !['root', 'project', 'out'].includes(key)))
      throw Error('Use cocut shortcut --root media-directory [--project project-uuid] [--out directory]')
    const { writeShortcut } = await import('../lib/desktop.js')
    console.log(await writeShortcut(v.root, resolve(v.out || '.'), v.project))
    return
  }
  if (v.app && command === 'doctor') {
    const { desktopStatus } = await import('../lib/desktop.js')
    console.log(JSON.stringify(await desktopStatus(v.root || process.cwd()), null, 2))
    return
  }
  if (v.app && command !== 'studio') {
    if (command !== 'install' || file !== 'codex' || rest.length || v.asr)
      throw Error('Use cocut install codex --app --root /path/to/studio')
    const { installDesktop } = await import('../lib/desktop.js')
    console.log(JSON.stringify(await installDesktop(v.root, v['dry-run'], v['follow-workspace']), null, 2))
    return
  }
  if (v.connect && (v.asr || !['mcp', 'install'].includes(command)))
    throw Error('--connect attaches to a running studio. Use --asr on the studio if necessary.')
  if (command === 'replay') {
    const { z } = await import('zod')
    const { realpath } = await import('node:fs/promises')
    const { under } = await import('../lib/library.js')
    const { playback } = await import('../lib/playback.js')
    const unknown = Object.keys(v).find((k) => !['out', 'from', 'duration', 'no-sfx'].includes(k))
    if (unknown || rest.length || !file)
      throw Error(
        'Use cocut replay project-uuid [--from seconds] [--duration seconds] [--out directory] [--no-sfx]'
      )
    const root = await realpath(resolve(v.out || '.cocut')),
      dir = await under(root, z.string().uuid().parse(file))
    if (dir !== join(root, file)) throw Error('Unsupported project link')
    const signal = new AbortController()
    process.once('SIGINT', () => signal.abort())
    const output = await playback(
      dir,
      { from: Number(v.from ?? 0), duration: Number(v.duration ?? 23), clicks: !v['no-sfx'] },
      signal.signal
    )
    console.log(JSON.stringify(output, null, 2))
    return
  }
  const mediaRoot = resolve(v.root || process.cwd())
  const root = resolve(v.out || (v.app ? join(mediaRoot, '.cocut') : '.cocut'))
  async function useExistingStudio() {
    if (command !== 'studio') return false
    const { installDesktop, studioStatus } = await import('../lib/desktop.js')
    if (root !== join(mediaRoot, '.cocut')) {
      if (!v.app) return false
      throw Error('The local plugin connects to <media-directory>/.cocut')
    }
    if (v.app && v['dry-run']) {
      console.log(JSON.stringify(await installDesktop(mediaRoot, true, v['follow-workspace']), null, 2))
      return true
    }
    const { studio: running, studioVersion, legacy } = await studioStatus(mediaRoot)
    if (legacy)
      throw Error(
        'An older Studio is running in this directory. Save your edits and restart it to use this version.'
      )
    if (running && (file || v.resume || v.port))
      throw Error(
        'Studio is already running here. Import the clip in the existing window or stop that Studio first.'
      )
    if (!v.app) {
      if (!running) return false
      if (Object.keys(v).some((k) => !['root', 'out'].includes(k)))
        throw Error('Studio is already running. Use the existing editor or choose another --out directory.')
      // A new Agent installation may have already opened this same directory.
      // Reuse its project and loopback key, even if it has yet to open a clip.
      const { studioRpc, studioTarget } = await import('../lib/studio-link.mjs')
      const { url } = await studioTarget(mediaRoot)
      const result = await studioRpc(mediaRoot, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'swarm_studio', arguments: {} },
      })
      const id = result?.result?.structuredContent?.project
      if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id))
        throw Error('A Studio is already running. Request swarm_studio from the connected Agent.')
      console.log('Project  ' + id + '\n可剪 Cocut Studio  ' + url + '?project=' + id)
      return true
    }
    const result = await installDesktop(mediaRoot, false, v['follow-workspace'])
    if (result.followWorkspace)
      console.log(
        '选区跟随范围为 ' + result.followWorkspace + '。请在 Codex 的 Hooks 设置中查看并决定是否信任。'
      )
    console.log('可剪 Cocut  ' + result.appUri)
    console.log('打开 Codex 中的可剪插件。如果插件尚未出现，重新连接 Codex。')
    if (running) {
      console.log('已连接这个素材目录中运行的剪辑台。')
      if (studioVersion !== result.version)
        console.warn('运行中的剪辑台与插件版本不同，保存草稿并重启剪辑台后可使用新版功能。')
    }
    return running
  }
  if (command === 'montage' || (command === 'studio' && rest.length)) {
    if (!file || !rest.length) throw Error('Choose at least two videos in story order')
    const unknown = Object.keys(v).filter(
      (k) =>
        ![
          'root',
          'out',
          'target',
          'aspect',
          'music',
          ...(command === 'studio' ? ['port', 'app', 'dry-run'] : []),
        ].includes(k)
    )
    if (unknown.length) throw Error('Unsupported montage flag --' + unknown[0])
    const { montageSource } = await import('../lib/montage.js')
    const initial = montageSource([file, ...rest], {
      target: v.target == null ? undefined : Number(v.target),
      music: v.music,
      aspect: v.aspect,
    })
    if (await useExistingStudio()) return
    const app = await studio({
      root,
      mediaRoot,
      initial,
      port: Number(v.port || 0),
      producer: command === 'studio',
    })
    process.once('SIGINT', app.close)
    process.once('SIGTERM', app.close)
    const job = app.active
    if (command === 'studio') {
      console.log(
        '可剪 Cocut Studio  ' + app.url + '\nProject  ' + job.id + '\nOutput  ' + root + '\nCtrl+C to stop'
      )
      job.done.then(() => {
        if (job.error) console.error(job.error)
      })
      return
    }
    try {
      await job.done
      if (job.error) throw Error(job.error)
      console.log(
        JSON.stringify(
          {
            project: job.id,
            mp4: join(job.dir, 'v1', 'cut.mp4'),
            frames: job.p.edit.frames,
            duration: job.p.edit.duration,
            shots: job.p.edit.spans.length,
          },
          null,
          2
        )
      )
    } finally {
      app.close()
    }
    return
  }
  if (v.aspect) throw Error('--aspect requires multiple videos')
  if (rest.length) throw Error('Too many arguments')
  if (['asset', 'selected', 'hook'].includes(command)) {
    if (command === 'hook' && file) {
      if (!['install', 'remove'].includes(file)) throw Error('Choose hook install or hook remove')
      const { configureFollow } = await import('../lib/follow.js')
      const result = await configureFollow({
        workspace: v.workspace,
        directory: root,
        host: v.host,
        dryRun: v['dry-run'],
        remove: file === 'remove',
      })
      console.log(JSON.stringify(result, null, 2))
      return
    }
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
    if (v.connect) {
      const { connectStudio } = await import('../lib/connected.js')
      return connectStudio(v.root)
    }
    const { runMcp } = await import('../lib/mcp.js')
    return runMcp(v.root, v.asr, v.share)
  }
  if (command === 'install') {
    if (
      rest.length ||
      Object.keys(v).some((k) => !['root', 'connect', 'asr', 'dry-run', 'follow-workspace'].includes(k))
    )
      throw Error('Use install HOST --root /path/to/footage')
    const { installMcp } = await import('../lib/install.js')
    console.log(
      JSON.stringify(
        await installMcp(file, { ...v, follow: v['follow-workspace'], dryRun: v['dry-run'] }),
        null,
        2
      )
    )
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
  if (v['script-captions'] && !source.script)
    throw Error('--script-captions requires --script and timed speech')
  source.scriptCaptions = v['script-captions']
  const options = { ...source.options, ...(v.plan ? JSON.parse(await readFile(v.plan, 'utf8')) : {}) }
  if (v['no-sfx']) options.sfx = false
  for (const key of [
    'style',
    'music',
    'voice',
    'camera',
    'trim',
    'mode',
    'pace',
    'dedupe',
    'burn',
    'target',
  ])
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
  if (await useExistingStudio()) return
  await mkdir(root, { recursive: true })
  if (command === 'studio') {
    source.extras =
      source.demo &&
      !v.agents &&
      !v.plan &&
      !v.style &&
      !v.music &&
      (!options.mode || options.mode === 'speech')
    const app = await studio({
      root,
      resume: v.resume,
      mediaRoot,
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
  const project = randomUUID(),
    dir = join(root, project)
  await mkdir(dir)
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
        project,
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
