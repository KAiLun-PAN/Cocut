import { atomicJson, readJSON } from './library.js'
import { editSchema } from './options.js'
import { isDeepStrictEqual } from 'node:util'
import { constants } from 'node:fs'
import { copyFile, mkdir, writeFile, mkdtemp, stat, rename, rm, lstat } from 'node:fs/promises'
import { join, resolve, basename } from 'node:path'
import { inspect, sound, frames } from './media.js'
import { parseSrt, retakes, plan, round } from './edit.js'
import { retries, fitWords, align } from './speech.js'
import { resolveLayers } from '../public/multitrack.js'
import { render } from './render.js'
import { makeReel } from './montage.js'

export async function analyze({
  path,
  dir,
  subtitle = '',
  script = '',
  scriptCaptions = false,
  threshold = -38,
  serial = false,
  signal,
  emit,
  transcribe,
}) {
  const meta = await inspect(path, signal)
  emit('master', 'probe', 0, meta.width + ' × ' + meta.height + ' · ' + round(meta.duration) + ' 秒', {
    meta,
  })
  const work = {
    vision: () => frames(path, meta, dir, emit, signal),
    sound: () => sound(path, meta, emit, signal, threshold, !!transcribe),
    story: async () => {
      const cues = transcribe ? await transcribe(path, signal) : parseSrt(subtitle, meta.duration)
      if (!Array.isArray(cues) || cues.length > 10000) throw Error('Invalid or very long transcript')
      if (script && !cues.length)
        throw Error('Script alignment needs speech timestamps. Use --srt or --asr.')
      for (const { id, start, end, text } of cues.slice(0, 100))
        emit('story', 'cue', start, text, { cue: { id, start, end, text } })
      return cues
        .filter((c) => c.start < meta.duration && c.end > c.start)
        .map((c) => ({ ...c, end: Math.min(c.end, meta.duration) }))
    },
  }
  const result = {}
  const run = async (role) => {
    emit(role, 'start', 0, { vision: '提取镜头', sound: '分析波形', story: '核对字幕与重录' }[role])
    result[role] = await work[role]()
    emit(
      role,
      'finish',
      meta.duration,
      { vision: '抽帧完成', sound: '音频分析完成', story: '文本核对完成' }[role]
    )
  }
  if (serial) {
    for (const role of Object.keys(work)) await run(role)
  } else await Promise.all(Object.keys(work).map(run))
  const { gaps = [], ...audio } = result.sound
  const speech = retries(fitWords(result.story, gaps), { script, gaps, duration: meta.duration, emit })
  const { cues, unresolved } = speech
  const candidates = [...speech.decisions, ...retakes(cues, emit)].sort((a, b) => a.start - b.start)
  if (scriptCaptions && !script)
    throw Error('Script captions require a reviewed script and time-aligned speech')
  const guidance = align(cues, script, candidates, scriptCaptions)
  let transcript = cues
  if (scriptCaptions) {
    if (!guidance.lines)
      throw Error((guidance.reason || '无可对齐的提词稿') + '。请检查文稿或关闭按稿分行。')
    transcript = guidance.lines
    guidance.scriptCaptions = true
    delete guidance.lines
    emit(
      'captions',
      'script',
      0,
      transcript.length + ' 句已对齐 · ' + guidance.uncertain.length + ' 句建议复听'
    )
  }
  if (script)
    emit(
      'captions',
      'align',
      0,
      '提词稿匹配 ' +
        Math.round(guidance.score * 100) +
        '% · ' +
        Object.keys(guidance.edits).length +
        ' 处校对'
    )
  return { meta, thumbs: result.vision, audio, cues: transcript, retakes: candidates, guidance, unresolved }
}
export async function createProject({
  path,
  dir,
  subtitle,
  name,
  signal,
  onEvent = () => {},
  playlist,
  library,
  resume = false,
  ...opts
}) {
  path = resolve(path)
  dir = resolve(dir)
  await mkdir(dir, { recursive: true })
  const controller = new AbortController()
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  const events = [],
    started = performance.now()
  const emit = (role, action, time, label, extra = {}) => {
    if (project.signal.aborted) return
    const event = {
      seq: events.length + 1,
      ms: Math.round(performance.now() - started),
      role,
      action,
      time: round(time),
      label,
      ...extra,
    }
    events.push(event)
    onEvent(event)
  }
  const project = { dir, path, name: name || basename(path), events, emit, signal: combined, version: 0 }
  try {
    const reel = playlist && !resume ? await makeReel(playlist, path, dir, emit, combined, library) : null
    const info = await stat(path)
    const signature = { size: info.size, mtime: info.mtimeMs }
    if (resume) {
      const manifest = await readJSON(join(dir, 'project.json'))
      if (manifest.path !== path || manifest.size !== signature.size || manifest.mtime !== signature.mtime)
        throw Error('The original source has changed. Re-analyze into a new project.')
      const analysis = await readJSON(join(dir, 'analysis.json'))
      const meta = await inspect(path, signal)
      if (
        meta.frames !== analysis.meta.frames ||
        meta.duration !== analysis.meta.duration ||
        meta.rate !== analysis.meta.rate
      )
        throw Error('Source timing has changed')
      const version = manifest.version
      if (!Number.isSafeInteger(version) || version < 1) throw Error('Expected a saved project version')
      const location = join(dir, 'v' + version)
      const options = editSchema.parse(await readJSON(join(location, 'options.json')))
      const edit = await readJSON(join(location, 'edit.json'))
      const output = manifest.draft ? null : await inspect(join(location, 'cut.mp4'), signal)
      if (output?.frames && output.frames !== edit.frames) throw Error('Export changed on disk')
      analysis.meta = meta
      if (!manifest.draft) events.push(...(await readJSON(join(location, 'events.json'))).slice(-60000))
      Object.assign(project, { analysis, edit, version, options, output, signature })
      return project
    }
    project.signature = signature
    project.analysis = await analyze({ path, dir, subtitle, signal: combined, emit, ...opts })
    if (reel) project.analysis.reel = reel
    await writeFile(join(dir, 'analysis.json'), JSON.stringify(project.analysis))
    return project
  } catch (e) {
    controller.abort()
    throw e
  }
}
// A history step can reuse verified media only for the exact same plan and
// pinned asset versions. Always publish a fresh, monotonically numbered version.
async function restoreMedia(p, history, opts, edit, staging) {
  if (!Number.isSafeInteger(history) || history < 1 || history > p.version) return
  const source = join(p.dir, 'v' + history)
  if (!(await lstat(source)).isDirectory()) throw Error('历史目录已变化')
  const saved = await readJSON(join(source, 'options.json'))
  const decision = await readJSON(join(source, 'edit.json'))
  if (
    !isDeepStrictEqual(saved, JSON.parse(JSON.stringify(opts))) ||
    !isDeepStrictEqual(decision, JSON.parse(JSON.stringify(edit)))
  )
    return
  // A Lab history entry can have a plan but no rendered media to restore.
  const check = await readJSON(join(source, 'verification.json')).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  if (!check) return
  if (check.video.frames !== edit.frames || check.video.rate !== edit.rate) return
  for (const file of [
    'cut.mp4',
    'edit.json',
    'verification.json',
    'captions.srt',
    'timeline.xml',
    'actions.json',
    'burn.srt',
    'score.wav',
    'storyboard.json',
    'graph.txt',
  ]) {
    const src = join(source, file)
    try {
      if (!(await lstat(src)).isFile()) throw Error('历史文件已变化')
      await copyFile(src, join(staging, file), constants.COPYFILE_FICLONE)
    } catch (e) {
      if (e.code !== 'ENOENT' || ['cut.mp4', 'edit.json', 'verification.json'].includes(file)) throw e
    }
  }
  const output = await inspect(join(staging, 'cut.mp4'), p.signal)
  if (output.frames && output.frames !== edit.frames) throw Error('历史视频帧数已变化')
  return output
}
// A Lab save can advance the on-disk version while an older Studio process
// stays open or a full render is still running. Check the head even if a
// previous intermediate version directory was moved away.
async function checkHead(p) {
  if (!p.version) return
  const head = await readJSON(join(p.dir, 'project.json'))
  if (head.version !== p.version) throw Error('已有同名版本或更新草稿，请重新打开项目后再保存')
}
export async function publish(p, opts = {}, history) {
  if (p.busy) throw Error('已有任务正在导出')
  p.busy = true
  let staging
  try {
    p.signal?.throwIfAborted()
    const version = p.version + 1,
      dir = join(p.dir, 'v' + version)
    const existing = await lstat(dir).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    if (existing) throw Error('已有同名版本，请重新打开项目后再保存')
    await checkHead(p)
    const edit = plan(p.analysis, opts)
    if (edit.layers) {
      if (!p.library) throw Error('This edit needs an open Studio media bin')
      edit.layers = resolveLayers(
        edit.layers,
        p.library.snapshot().assets,
        edit.frames,
        p.analysis.meta.fps
      )
      opts = { ...opts, layers: edit.layers }
      for (const layer of edit.layers) {
        p.emit(
          layer.track.startsWith('v') ? 'vision' : 'sound',
          'asset',
          layer.at / p.analysis.meta.fps,
          '拖入 ' + layer.track.toUpperCase() + ' · ' + p.library.get(layer.asset).name,
          { layer }
        )
      }
    }
    for (const prop of edit.proposals)
      p.emit(
        prop.type === 'pause' ? 'sound' : prop.type === 'montage' ? 'vision' : 'story',
        prop.blocked ? 'skip' : 'cut',
        prop.start,
        prop.blocked || prop.reason,
        { end: prop.end }
      )
    for (const span of edit.spans)
      p.emit('master', 'splice', span.start, '保留 ' + span.start + '–' + span.end + ' 秒', { span })
    for (const cue of edit.captions) p.emit('captions', 'place', cue.start, cue.text, { cue })
    if (edit.storyboard) {
      const { scenes, music, sounds, shots } = edit.storyboard
      for (const scene of scenes)
        p.emit('graphics', 'scene', scene.start, '动效 · ' + (scene.title || scene.lines.join(' / ')), {
          scene,
        })
      for (const shot of shots || [])
        p.emit('vision', 'reframe', shot.at / p.analysis.meta.fps, '切到近景', { shot })
      if (music !== 'off' || sounds.length)
        p.emit('music', 'bed', 0, '配乐 · ' + music + ' / ' + sounds.length + ' 处音效')
    }
    // A reader only sees complete versions. Two servers can open the same
    // project, but rename cannot replace a populated version directory.
    staging = await mkdtemp(join(p.dir, '.render-'))
    const output =
      (await restoreMedia(p, history, opts, edit, staging)) ??
      (await render(p.path, p.analysis, edit, staging, p.emit, p.signal, opts, p.library))
    await writeFile(join(staging, 'events.json'), JSON.stringify(p.events, null, 2))
    await writeFile(join(staging, 'options.json'), JSON.stringify(opts, null, 2))
    await checkHead(p)
    p.signal?.throwIfAborted()
    await rename(staging, dir)
    try {
      await atomicJson(join(p.dir, 'project.json'), { path: p.path, name: p.name, ...p.signature, version })
    } catch (e) {
      await rename(dir, staging)
      throw e
    }
    Object.assign(p, { edit, version, output, options: opts })
    return { version, dir, output }
  } finally {
    p.busy = false
    if (staging) await rm(staging, { recursive: true, force: true, maxRetries: 3 })
  }
}
