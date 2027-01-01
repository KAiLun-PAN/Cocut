// Optional, declarative overlays live in the same immutable version as the
// timeline. A scene read alone never changes a project.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { studio, studioSelection } from './studio.js'
import { commitStudio } from './writeback.js'
import { mediaFields } from './control-store.js'
import { fps } from './web/core.js'
import { sceneLang } from './web/scene.js'

const source = z.string().max(200000)
const unit = z.number().min(0).max(1)
const edit = z
  .object({
    id: z.string().min(1).max(128),
    text: z.string().max(1000).optional(),
    x: unit.optional(),
    y: unit.optional(),
    scale: z.number().min(0.2).max(3).optional(),
    rotate: z.number().min(-180).max(180).optional(),
    opacity: unit.optional(),
  })
  .strict()
export const sceneInput = {
  action: z.enum(['read', 'write', 'patch']),
  project: z.string().uuid().optional(),
  revision: z.number().int().positive().optional(),
  code: source.optional(),
  selectionId: z.string().uuid().optional(),
  edits: z.array(edit).min(1).max(64).optional(),
  note: z.string().max(240).optional(),
  actor: z.string().max(40).optional(),
}
const agentInput = z.object(sceneInput).strict()
const pageInput = z
  .object({
    project: z.string().uuid(),
    code: source.optional(),
    base: sceneInput.revision,
  })
  .strict()

async function optional(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch (e) {
    if (e.code !== 'ENOENT' && !(e instanceof SyntaxError)) throw e
  }
}
function parse(code) {
  const model = sceneLang.read(code)
  if (!model.ok) throw Error('第 ' + model.line + ' 行 · ' + model.error)
  return model
}

// Restrict a targeted patch to the exact selected objects. A whole-clip
// selection also authorizes its bound elements, never a frame or partial range.
function patch(selected, model, edits) {
  const ids = new Set(selected.elements?.map(({ id }) => id))
  const clips = new Set(
    selected.items
      .filter(
        (i) =>
          !i.locked &&
          !selected.frame &&
          i.timeline.start === i.clipBounds.start &&
          i.timeline.endExclusive === i.clipBounds.endExclusive
      )
      .map((i) => i.clip)
  )
  const used = new Set()
  const changes = edits.map(({ id, text, ...values }) => {
    const el = model.elements.find((e) => e.id === id)
    if (!el || used.has(id) || !(ids.size ? ids.has(id) : clips.has(el.scene.opts.clip)))
      throw Error('请只修改当前选中的元素，每项提交一次')
    if (text === undefined && !Object.keys(values).length) throw Error('请指定需要修改的文字或属性')
    used.add(id)
    if (text !== undefined && (el.type !== 'text' || !el.textNode)) throw Error('所选元素不是可编辑文字')
    for (const key of Object.keys(values)) {
      if (!el.obj || !sceneLang.kinds[el.type]?.fields?.some((f) => f.key === key) || el.driven?.[key])
        throw Error(id + ' 无法单独修改 ' + key + '，请读取场景控件')
    }
    return { el, text, values }
  })
  // Work right-to-left so source locations from the original parse stay valid.
  let code = model.src
  for (const { el, text, values } of changes.sort((a, b) => b.el.node.s - a.el.node.s)) {
    for (const [key, value] of Object.entries(values)) {
      const obj = parse(code).elements.find((e) => e.id === el.id).obj
      code = sceneLang.setProp(code, obj, key, value)
    }
    if (text !== undefined) code = sceneLang.setText(code, el.textNode, text)
  }
  return code
}

// A shared control can update multiple scenes. Report only affected clips,
// including removals, and never manufacture extra tracks for unbound overlays.
function targets(p, previous, next, actor) {
  // Group by anchor so inserting a new scene before an unchanged one
  // cannot trigger another collaboration cursor on that later clip.
  const anchor = (s) => JSON.stringify([s.opts.clip, s.opts.at])
  const snapshots = (model) => {
    const views = new Map()
    for (const scene of model.scenes) {
      const key = anchor(scene)
      const elements = scene.elements.map((e) => [e.type, e.text, e.now])
      views.set(key, (views.get(key) || '') + JSON.stringify([scene.opts, elements]))
    }
    return views
  }
  const old = snapshots(previous)
  const current = snapshots(next)
  const rows = new Map()
  let at
  for (const model of [previous, next]) {
    for (const scene of model.scenes) {
      const key = anchor(scene)
      if (old.get(key) === current.get(key)) continue
      const c = p.clips.find((item) => item.id === scene.opts.clip)
      if (c)
        rows.set(c.id, {
          clip: c.id,
          track: c.track,
          at: c.at,
          start: c.at,
          end: c.at + c.frames,
          actor: actor || '调整画面',
          label: scene.name,
        })
      const start = c?.at ?? Math.round(scene.opts.at?.[0] * fps(p.rate))
      if (Number.isFinite(start)) at = Math.min(at ?? Infinity, Math.max(0, start))
    }
  }
  return { targets: [...rows.values()], at }
}

async function access(args, manual) {
  const { p, edit, dir } = await studio()
  if (args.project !== p.id && (args.project || args.action !== 'read'))
    throw Error('工程已变化，请重新读取')
  const code = edit.liteScene ?? ''
  const view = { project: p.id, version: p.version, revision: p.version, code }
  if (args.action === 'read') {
    const selected = await studioSelection()
    const change = await optional(join(dir, 'v' + p.version, 'change.json'))
    const live = selected.version === p.version && selected.project === p.id
    const info = {
      ...view,
      selectionId: live ? selected.selectionId : undefined,
      selection: live ? (selected.elements ?? []) : [],
      by: change?.by,
      note: change?.note,
    }
    if (manual) return info
    const model = parse(code)
    const line = (at) => code.slice(0, at).split('\n').length
    // Report exactly what a timeline click will expose. The agent can audit
    // new graphics without opening a panel or changing the user's selection.
    const panels = p.clips.map((clip) => {
      const { id } = clip
      const media = {
        clip: id,
        keys: Object.keys(mediaFields(p, clip)),
        ...(p.controls?.[id]?.source && { source: p.controls[id].source.map((f) => f.label) }),
      }
      const group = sceneLang.clipFields(model, id)
      if (!group) return { ...media, mode: p.controls?.[id] ? 'media' : 'basic' }
      return {
        ...media,
        mode: 'scene',
        ...(group.inactive?.length && { inactive: group.inactive.map((c) => c.label) }),
        authored: group.authored,
        title: group.scene.name,
        texts: group.texts.map((item) => item.props.edit || sceneLang.label(item)),
        previews: group.previews,
        controls: group.controls.map((item) => item.label),
        elements: group.elements?.map((item) => item.id),
      }
    })
    return {
      ...info,
      panels,
      videoResult: p.videoResult,
      unboundControls: model.controls.filter((c) => !c.targets.length).map((c) => c.id),
      selection: info.selection.map((item) => {
        const node = model.elements.find((e) => e.id === item.id)?.node
        return node ? { ...item, lines: [line(node.s), line(node.e)] } : item
      }),
      rate: p.rate,
      clips: p.clips.map(({ id, type, track, name, at, frames }) => ({
        id,
        type,
        track,
        name,
        at,
        frames,
      })),
      elements: model.elements.map((e) => ({
        id: e.id,
        type: e.type,
        text: e.text,
        clip: e.scene.opts.clip,
      })),
      controls: model.controls.map((c) => ({ id: c.id, label: c.label })),
      frame: { width: p.width, height: p.height },
    }
  }
  if (args.revision !== p.version) throw Error('工程已更新到 revision ' + p.version + '，请重新读取后再改')
  const model = parse(code)
  let text = args.code
  if (args.action === 'patch') {
    if (text !== undefined || !args.edits || !args.selectionId)
      throw Error('patch 需要 selectionId 和 edits，不接受整段代码')
    const selected = await studioSelection(args.selectionId)
    if (
      selected.selectionId !== args.selectionId ||
      selected.project !== p.id ||
      selected.version !== p.version
    )
      throw Error('选区已变化或已过期，请重新选择')
    text = patch(selected, model, args.edits)
  } else if (text === undefined || args.edits || args.selectionId) {
    throw Error('write 需要完整 code，选区修改请使用 patch')
  }
  if (text === code) return { ...view, changed: [], status: 'ready' }
  const next = parse(source.parse(text))
  for (const { opts } of next.scenes) {
    if (typeof opts.clip === 'string') {
      // A prior clip may have been removed. Keep its dormant binding intact.
      if (!p.clips.some((c) => c.id === opts.clip) && !model.scenes.some((s) => s.opts.clip === opts.clip))
        throw Error('找不到场景绑定的片段，请重新读取时间线')
    } else if (
      !Array.isArray(opts.at) ||
      opts.at.length !== 2 ||
      !opts.at.every(Number.isFinite) ||
      opts.at[0] < 0 ||
      opts.at[1] <= opts.at[0]
    )
      throw Error('场景需要片段 ID 或有效的起止秒数')
  }
  const saved = await commitStudio({ project: p.id, version: p.version }, manual ? 'manual' : 'ai', {
    code: text,
    selectionId: args.selectionId,
    actor: args.actor,
    note: args.note,
    ...targets(p, model, next, args.actor),
  })
  return { ...saved, revision: saved.version, code: text, by: args.actor, note: args.note }
}

export async function sceneFromPage(body) {
  const { project, code, base } = pageInput.parse(body)
  return access({ action: code === undefined ? 'read' : 'write', project, code, revision: base }, true)
}

export async function sceneFromAgent(body) {
  return access(agentInput.parse(body), false)
}
