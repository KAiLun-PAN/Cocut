// Panel preferences never alter edit.json or consume an undo step. The agent
// can suggest labels and presets, but each field still uses a real clip editor.
import { createHash } from 'node:crypto'
import { readFile, mkdir, rmdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { cueArt, finishFields, layerSchema } from '../lib/options.js'
import { selection } from './web/core.js'
import { sceneLang } from './web/scene.js'
import { save, studio, studioSelection } from './studio.js'

const label = z.string().trim().min(1).max(32)
const preset = z.object({ label, value: z.union([z.number(), z.string().max(1000)]) }).strict()
const field = z
  .object({
    key: z.enum(['gain', 'music', 'opacity', 'fit', 'x', 'y', 'scale', 'text']),
    label: label.optional(),
    presets: z.array(preset).max(6).optional(),
  })
  .strict()
// Source suggestions are data for a modification request. They are never
// evaluated or passed to the local clip editor as if they affected pixels.
const sourceField = z
  .object({
    label,
    current: label,
    choices: z.array(label).min(1).max(6),
  })
  .strict()
  .refine(({ current, choices }) => new Set([current, ...choices]).size === choices.length + 1)
const panel = z
  .object({
    title: label.optional(),
    fields: z.array(field).max(8),
    source: z.array(sourceField).min(1).max(6).optional(),
  })
  .strict()
export const controlInput = {
  action: z.enum(['read', 'prepare', 'write', 'clear']),
  sampleFrame: z.number().int().nonnegative().optional(),
  project: z.string().uuid(),
  clip: z.string().min(1).max(128),
  version: z.number().int().positive().optional(),
  selectionId: z.string().uuid().optional(),
  panel: panel.optional(),
}
const input = z.object(controlInput).strict()
const linked = (p, clip) => clip.track === 'v1' && clip.asset === 'main' && !!p.videoResult?.blender
export function mediaFields(p, clip) {
  const { gain, opacity, fit, x, y, scale } = layerSchema.shape
  switch (clip.track) {
    case 'v1':
      return p.assets?.find((a) => a.id === clip.asset)?.audio === false ? {} : { gain }
    case 'a2':
    case 'a3':
      return { gain }
    case 'v2':
    case 'v3':
      return { opacity, fit, x, y, scale }
    case 'score':
      return { music: finishFields.music, ...(clip.gain != null ? { gain } : {}) }
    case 'sub':
      return { text: z.string().trim().min(1).max(1000), x, y }
    case 'title':
      return { text: cueArt.shape.title }
    default:
      return {}
  }
}
function valid(p, clip, value) {
  const allowed = mediaFields(p, clip)
  if (
    value.source &&
    (!linked(p, clip) || new Set(value.source.map((f) => f.label)).size !== value.source.length)
  )
    return false
  const used = new Set()
  for (const { key, presets } of value.fields) {
    if (!Object.hasOwn(allowed, key) || used.has(key)) return false
    used.add(key)
    if (presets?.some((item) => !allowed[key].safeParse(item.value).success)) return false
  }
  return true
}

const key = (clip) => JSON.stringify([clip.id, clip.track, clip.asset, clip.metadata?.cue])
export const controlFile = (cache) => join(dirname(cache), 'controls.json')

async function entries(file) {
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return new Map()
    return new Map(Object.entries(raw))
  } catch (e) {
    if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e
    return new Map()
  }
}
export async function loadControls(file, p) {
  const rows = await entries(file)
  const controls = []
  for (const clip of p.clips) {
    const value = rows.get(key(clip))
    if (!value) continue
    const saved = panel.safeParse(value)
    if (saved.success && valid(p, clip, saved.data)) controls.push([clip.id, saved.data])
  }
  if (controls.length) {
    p.controls = Object.fromEntries(controls)
    p.controlsStamp = createHash('sha256').update(JSON.stringify(controls)).digest('hex')
  }
}

export async function controlsFromAgent(args) {
  const { action, project, version, clip, selectionId, sampleFrame, panel: value } = input.parse(args)
  const { p, cache, edit } = await studio()
  if (project !== p.id || (version !== undefined && version !== p.version))
    throw Error('工程或版本已变化，请重新读取')
  const target = p.clips.find((c) => c.id === clip)
  if (!target) throw Error('片段已变化，请重新读取')
  const { at, frames, track, name, asset } = target
  const model = edit.liteScene && sceneLang.read(edit.liteScene)
  const scene = model?.ok && sceneLang.clipFields(model, clip)
  const exists = p.controls && Object.hasOwn(p.controls, clip)
  // Media settings can still apply to a trim selection. For a whole clip
  // the scene takes their place, while the Blender handoff remains visible.
  const mode = (configured) => (scene ? 'scene' : configured ? 'media' : 'basic')
  const state = {
    project,
    clip,
    version: p.version,
    mode: mode(exists),
    keys: Object.keys(mediaFields(p, target)),
    timeline: { at, endExclusive: at + frames, rate: p.rate, track, name },
    ...(asset && { media: p.assets.find((a) => a.id === asset)?.name }),
    ...(linked(p, target) && { blender: selection(p, { [clip]: null }).items[0].videoResult.blender }),
  }
  if (sampleFrame !== undefined) {
    if (action !== 'read' || sampleFrame < at || sampleFrame >= at + frames)
      throw Error('请读取片段范围内的预览帧')
    state.sampleFrame = sampleFrame
  }
  const selected = async () => {
    const s = await studioSelection(selectionId)
    return s.project === project &&
      s.version === p.version &&
      !s.frame &&
      s.items.some((i) => i.clip === clip && !i.locked)
      ? s.selectionId
      : undefined
  }
  if (action === 'read') {
    return { ...state, selectionId: await selected(), ...(exists && { panel: p.controls[clip] }) }
  }
  // Provision an empty inspector during production, before the first click.
  // Replacing a user's configuration still requires their current selection.
  const preparing = action === 'prepare'
  if (preparing && (selectionId || p.tracks.find((t) => t.id === track)?.locked))
    throw Error('请检查锁定状态及面板操作')
  if (preparing && scene && value?.fields.length)
    throw Error('整段已使用场景面板，请用 cocut_lab_scene 配置画面参数')
  if (version !== p.version || (!preparing && (!selectionId || selectionId !== (await selected()))))
    throw Error('选区或版本已变化，请重新选择')
  if ((action !== 'clear') !== !!value) throw Error('prepare 和 write 需要面板配置，clear 无需配置')
  if (value && !valid(p, target, value)) throw Error('请检查面板字段、重复项和预设范围')
  const file = controlFile(cache)
  const lock = file + '.lock'
  await mkdir(dirname(file), { recursive: true })
  await mkdir(lock).catch((e) => {
    if (e.code === 'EEXIST') throw Error('面板更新中，请稍后重试')
    throw e
  })
  try {
    const rows = await entries(file)
    const populated = value?.fields.length || value?.source?.length
    if (preparing && (!populated || rows.has(key(target)))) throw Error('只能为未配置的片段准备新面板')
    if (populated) rows.set(key(target), value)
    else rows.delete(key(target))
    if (preparing ? (await studio()).p.version !== version : selectionId !== (await selected()))
      throw Error('选区或版本已变化，请重新选择')
    await save(file, Object.fromEntries(rows))
    return { ...state, mode: mode(populated), selectionId, ...(populated && { panel: value }) }
  } finally {
    await rmdir(lock)
  }
}
