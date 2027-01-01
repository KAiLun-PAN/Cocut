// A Lab save advances the editable plan only. Encoding and verification are
// separate operations and never block selection or history navigation.
import { checkInsert, gesture, manualOptions, historyStep, sceneCutGuard } from './manual.js'
import { prepareInsertAsset } from './insert-asset.js'
import { activeReports, editTargets } from './activity.js'
import { randomUUID, createHash } from 'node:crypto'
import { readFile, writeFile, mkdir, mkdtemp, rename, rm, stat, lstat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isDeepStrictEqual as equal } from 'node:util'
import { z } from 'zod'
import { plan } from '../lib/edit.js'
import { trackOrder } from '../lib/track-order.js'
import { editSchema, cueArt } from '../lib/options.js'
import { primaryOf, adjustLayers, resolveLayers } from '../public/multitrack.js'
import { editSubtitle, retimeSubtitles } from '../public/changes.js'
import { studio, studioSelection } from './studio.js'

const read = async (file) => JSON.parse(await readFile(file, 'utf8'))
export const fingerprint = (options) =>
  createHash('sha256')
    .update(JSON.stringify(editSchema.parse(options)))
    .digest('hex')
const base = { project: z.string().uuid(), version: z.number().int().positive() }
export const versionSchema = z.object(base).strict()
const position = z.number().min(0).max(1)
const attrs = z
  .object({
    text: z.string().trim().min(1).max(1000),
    gain: z.number().min(0).max(2),
    opacity: position,
    scale: position.min(0.1),
    x: position,
    y: position,
    all: z.boolean(),
    reset: z.boolean(),
    fit: z.enum(['cover', 'contain', 'pip']),
    at: z.number().int().nonnegative(),
    from: z.number().int().nonnegative(),
    frames: z.number().int().positive(),
    lines: cueArt.shape.lines,
    highlight: cueArt.shape.highlight,
    kind: cueArt.shape.kind,
    music: z.enum(['off', 'soul', 'talk', 'scenic']),
  })
  .partial()
  .strict()
export const editInput = z
  .object({
    ...base,
    selectionId: z.string().uuid(),
    edits: z
      .array(z.object({ id: z.string().min(1), values: attrs }).strict())
      .min(1)
      .max(128),
  })
  .strict()
function only(values, keys) {
  if (!Object.keys(values).length || Object.keys(values).some((k) => !keys.includes(k)))
    throw Error('此片段支持的字段为 ' + keys.join('、'))
}
function split(row, at, frames, item, primary) {
  const a = item.timeline.start - at,
    b = item.timeline.endExclusive - at
  if (a < 0 || b > frames || b <= a) throw Error('片段边界变化，请重新选择')
  const piece = (l, r, middle) => ({
    ...row,
    id: middle ? row.id : 'part-' + randomUUID(),
    from: row.from + l,
    ...(primary ? { to: row.from + r } : { at: at + l, frames: r - l }),
  })
  return [
    ...(a ? [piece(0, a, false)] : []),
    piece(a, b, true),
    ...(b < frames ? [piece(b, frames, false)] : []),
  ]
}
export function scopedOptions(s, selected, edits) {
  const canSplit = sceneCutGuard(s.edit)
  const options = structuredClone(s.published),
    used = new Set()
  for (const { id, values } of edits) {
    const i = selected.items.find((x) => x.clip === id)
    if (!i || used.has(id) || i.locked) throw Error('请只修改选中且未锁定的片段，每项提交一次')
    used.add(id)
    const full =
      i.timeline.start === i.clipBounds.start && i.timeline.endExclusive === i.clipBounds.endExclusive
    if (!full) canSplit(id)
    const cue = i.metadata?.cue
    if (i.type === 'caption' || i.type === 'title') {
      if (!full) throw Error('请选中完整的字幕或图文，避免修改框外文字')
      if (i.type === 'caption') {
        only(values, ['text', 'x', 'y', 'all', 'reset'])
        if (!values.text && values.x == null && values.y == null && !values.reset)
          throw Error('请指定字幕内容或位置')
        const index = i.metadata?.index
        if (index == null && s.edit.captions.filter((c) => c.id === cue).length !== 1)
          throw Error('同一句字幕有多个位置，无法只改此处')
        const at = index ?? s.edit.captions.findIndex((c) => c.id === cue)
        if (!cue || s.edit.captions[at]?.id !== cue) throw Error('字幕已变化，请重新选择')
        editSubtitle(options, s.edit, at, values)
      } else {
        if (!cue || s.edit.storyboard?.scenes?.filter((c) => c.cue === cue).length > 1)
          throw Error('同一图文有多个位置，无法只改此处')
        only(values, ['text', 'lines', 'highlight', 'kind'])
        const art = (options.art ??= [])
        let card = art.find((a) => a.cue === cue)
        if (!card) {
          card = { cue, kind: i.metadata.layout }
          art.push(card)
        }
        const { text, ...rest } = values
        Object.assign(card, rest)
        if (text !== undefined) card.title = text
      }
    } else if (i.trackId === 'v1') {
      only(values, ['gain'])
      const spans = (options.primary ??= primaryOf(s.edit))
      const index = spans.findIndex((r) => r.id === id)
      if (index < 0) throw Error('主轨已变化')
      const row = spans[index]
      if ((row.gain ?? 1) === values.gain) throw Error('主轨音量未变化')
      spans.splice(
        index,
        1,
        ...split(row, i.clipBounds.start, row.to - row.from, i, true).map((c) =>
          c.id === id ? { ...c, gain: values.gain } : c
        )
      )
    } else if (['v2', 'v3', 'a2', 'a3'].includes(i.trackId)) {
      only(values, [
        ...(i.trackId[0] === 'v' ? ['opacity', 'fit', 'x', 'y', 'scale'] : ['gain']),
        ...(full ? ['at', 'from', 'frames'] : []),
      ])
      const index = options.layers.findIndex(
        (c) => c.id === id && c.track === i.trackId && c.asset === i.asset
      )
      if (index < 0) throw Error('图层已变化')
      const row = options.layers[index]
      if (!full) options.layers.splice(index, 1, ...split(row, row.at, row.frames, i, false))
      const delta = { ...values }
      if (['scale', 'x', 'y'].some((k) => k in delta)) delta.fit ??= 'pip'
      options.layers = adjustLayers(options.layers, [{ id, ...delta }])
    } else if (i.trackId === 'score' && full) {
      // Legacy scores mix generated cue effects into the same file as the
      // bed. Changing gain would also change those effects.
      only(values, s.edit.storyboard?.sounds?.length ? ['music'] : ['music', 'gain'])
      if (values.music !== undefined) options.music = values.music
      if (values.gain !== undefined) options.musicGain = values.gain
    } else throw Error('当前工具不支持单独修改此对象或范围')
  }
  if (
    options.primary &&
    edits.some((e) => selected.items.some((i) => i.clip === e.id && i.trackId === 'v1'))
  )
    retimeSubtitles(options, s.edit, options.primary)
  return editSchema.parse(options)
}
// Older lab builds stored receipts in a separate per-version cache.
// Never let a stale cache entry supersede the immutable version's receipt.
async function receipt(ctx, version = ctx.p.version) {
  const { cache, dir, p } = ctx
  if (!Number.isSafeInteger(version) || version < 1 || version > p.version) return
  const name = 'v' + version
  try {
    const change = await read(join(dir, name, 'change.json')).catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return read(join(dirname(cache), name, 'change.json'))
    })
    if (
      change.project === p.id &&
      change.version === version &&
      change.previous === version - 1 &&
      change.fingerprint === fingerprint(await read(join(dir, name, 'options.json')))
    )
      return change
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
}

export async function studioStatus(project, snapshot) {
  const ctx = snapshot ?? (await studio())
  const { p } = ctx
  if (project && project !== p.id) throw Error('工程已切换')
  const [change, agents] = await Promise.all([receipt(ctx), activeReports(ctx)])
  return {
    project: p.id,
    version: p.version,
    stamp: p.id + '-v' + p.version,
    status: 'ready',
    draft: !!p.draft,
    baseVersion: p.baseVersion ?? p.version,
    agents,
    controlsStamp: p.controlsStamp,
    targets: change?.targets,
    undo: !!(change?.past?.length ?? (change && !change.undo)),
    redo: !!(change?.future?.length ?? change?.undo),
    direction: change?.direction,
    author: change?.author,
    at: change?.at,
    changed: change?.changed,
  }
}

// A gesture in the editor acts on what is selected now. A reference held by
// an agent names its own clips, however many picks or edits came after it.
async function verifySelection(args, current) {
  const selected = await studioSelection(current ? undefined : args.selectionId)
  if (selected.elements?.length) throw Error('已选中画面元素，请使用 cocut_lab_scene 的 patch 修改')
  if (
    !selected.items.length ||
    selected.selectionId !== args.selectionId ||
    selected.project !== args.project ||
    selected.version !== args.version
  )
    throw Error('选区对应的片段已变化，请重新读取选区，读不到时请用户重新选择')
  return selected
}
export function checkPlan(s, after, selected, edits) {
  if (s.edit.frames !== after.frames || s.edit.rate !== after.rate)
    throw Error('成片长度或帧率发生意外变化')
  if (equal(s.edit, after)) throw Error('修改没有产生变化')
  const targets = edits.map((e) => selected.items.find((i) => i.clip === e.id))
  const all = edits.some((e) => e.values.all)
  const allowed = (kind, cue) =>
    targets.some(
      (i, j) =>
        i.type === kind && i.metadata.cue === cue && (kind !== 'caption' || edits[j].values.text != null)
    )
  if (s.edit.captions.length !== after.captions.length) throw Error('修改会改变其他字幕的分段，已停止')
  for (const [idx, c] of s.edit.captions.entries()) {
    const next = after.captions[idx]
    const target = targets.findIndex(
      (i) =>
        i.type === 'caption' &&
        i.metadata.cue === c.id &&
        (i.metadata.index == null || i.metadata.index === idx)
    )
    const values = edits[target]?.values
    if (
      next.id !== c.id ||
      next.start !== c.start ||
      next.end !== c.end ||
      (values?.text == null && next.text !== c.text) ||
      (!values && !all && !equal(next, c)) ||
      (!values && all && !equal({ ...next, x: c.x, y: c.y }, { ...c, x: c.x, y: c.y }))
    )
      throw Error('修改会影响其他字幕，已停止')
  }
  const unrelated = (edit) =>
    edit.storyboard?.scenes?.filter((c) => !allowed('title', c.cue) && !allowed('caption', c.cue)) || []
  if (!equal(unrelated(s.edit), unrelated(after))) throw Error('修改会改变其他图文，已停止')
}

const direct = z.object({ ...base, selectionId: z.string().uuid().optional(), gesture }).strict()
export const submitManual = (input) => commitStudio(input, 'manual')
// Library snapshots call older asset versions "history". On disk the same
// versions are stored under "revisions". Keep pinned revisions on every save.
function resolvePlan(analysis, library, options) {
  const next = plan(analysis, options)
  if (next.layers) {
    const assets = library.items.map((item) => ({ ...item, history: item.revisions ?? item.history }))
    next.layers = resolveLayers(next.layers, assets, next.frames, analysis.meta.fps)
    options.layers = next.layers
  }
  // Compare the same JSON representation that readers and future edits see.
  return JSON.parse(JSON.stringify(next))
}

const changedOnDisk = () => Error('工程已变化，请重新读取最新版本')
async function generation(files) {
  return Promise.all(
    files.map(async (path) => {
      const info = await stat(path, { bigint: true })
      return [info.ino, info.size, info.mtimeNs, info.ctimeNs]
    })
  )
}

async function persist(ctx, snapshot, check, manifest, options, edit, change) {
  const { dir } = ctx
  const target = join(dir, 'v' + change.version)
  const stage = await mkdtemp(join(dir, '.draft-'))
  const folder = join(stage, 'version')
  const put = (file, data) => writeFile(file, JSON.stringify(data), { mode: 0o600, flag: 'wx' })
  try {
    await mkdir(folder)
    for (const [name, data] of Object.entries({ edit, options, change }))
      await put(join(folder, name + '.json'), data)
    await put(join(stage, 'project.json'), manifest)
    // All writers, even old Studio processes, compete for the same vN.
    // A non-empty version directory cannot be replaced by rename.
    const existing = await lstat(target).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    if (existing) throw changedOnDisk()
    await check()
    if (!equal(snapshot.before, await generation(snapshot.files))) throw changedOnDisk()
    try {
      await rename(folder, target)
    } catch (e) {
      if (['EEXIST', 'ENOTEMPTY'].includes(e.code)) throw changedOnDisk()
      throw e
    }
    try {
      // The manifest is the only publication point. Until the rename, all
      // readers continue to see the complete prior version.
      await rename(join(stage, 'project.json'), join(dir, 'project.json'))
    } catch (e) {
      await rename(target, folder)
      throw e
    }
  } finally {
    await rm(stage, { recursive: true, force: true, maxRetries: 3 })
  }
}

// Scene writes use exactly the same publication lock and history as the timeline.
// Only the internal scene handler can supply the third argument.
export async function commitStudio(input, mode = 'ai', scene) {
  const direction = mode === true || mode === 'undo' ? 'undo' : mode === 'redo' ? 'redo' : undefined
  const manual = mode === 'manual'
  const schema = direction || scene ? versionSchema : manual && input.gesture ? direct : editInput
  const args = schema.parse(input)
  const ctx = await studio(),
    { dir, p } = ctx
  if (args.project !== p.id || args.version !== p.version) throw Error('工程或版本已变化，请重新选择')
  const currentDir = join(dir, 'v' + p.version)
  const files = [
    join(dir, 'project.json'),
    join(currentDir, 'options.json'),
    join(currentDir, 'edit.json'),
    join(dir, 'analysis.json'),
    join(dir, 'library.json'),
  ]
  const before = await generation(files)
  const [manifest, published, edit, analysis, library] = await Promise.all(files.map(read))
  if (manifest.version !== p.version || (ctx.edit && !equal(ctx.edit, edit))) throw changedOnDisk()
  const source = await stat(join(dirname(dirname(dir)), basename(manifest.path)))
  if (source.size !== manifest.size || (manifest.mtime != null && source.mtimeMs !== manifest.mtime))
    throw Error('原片已变化，请重新分析')
  const insert = args.gesture?.type === 'insert' ? args.gesture : null
  const reorder = args.gesture?.type === 'reorder'
  const selected = direction || insert || reorder || scene ? null : await verifySelection(args, manual)
  const current = await receipt(ctx)
  if (manifest.draft && !current) throw Error('草稿版本记录不完整，请重新核对工程')
  const baseVersion = manifest.draft ? manifest.baseVersion : p.version
  if (!Number.isSafeInteger(baseVersion) || baseVersion < 1 || baseVersion > p.version)
    throw changedOnDisk()
  const version = p.version + 1
  const { past, future, step } = historyStep(current, direction, version)
  const previous = step && (await receipt(ctx, step))
  if (direction && !previous) throw Error('历史版本不一致，请刷新工程')
  const author = direction ? previous.author || 'ai' : manual ? 'user' : 'ai'
  const s = { ...ctx, published, edit, analysis, library }
  let inserted
  if (insert) {
    if (!equal(ctx.library, library) || !equal(ctx.analysis, analysis)) throw changedOnDisk()
    inserted = 'clip-' + randomUUID()
    if (insert.track !== 'v1' && ['main', 'score'].includes(insert.asset)) {
      checkInsert(s, insert)
      s.p = { ...p, assets: p.assets.slice() }
      args.gesture = await prepareInsertAsset(s, insert)
      // A virtual source is pinned as a real library revision. This is the
      // only submitted document allowed to change before the draft commits.
      const after = await generation(files)
      if (!equal(before.slice(0, -1), after.slice(0, -1))) throw changedOnDisk()
      before[before.length - 1] = after.at(-1)
      s.library = await read(files.at(-1))
    }
    // A bin entry may go offline without changing the cached project JSON.
    // Pin its identity through publication, including newly imported media.
    const asset = checkInsert(s, args.gesture)
    const path =
      s.files.get(asset.file)?.src ??
      s.library.items.find((item) => item.id === asset.studioId && item.revision === asset.revision)?.path
    if (!path) throw Error('素材已离线，请刷新素材区')
    const [sourceVersion] = await generation([path]).catch((e) => {
      if (e.code === 'ENOENT') throw Error('素材已离线，请刷新素材区')
      throw e
    })
    files.push(path)
    before.push(sourceVersion)
  }
  const restore = direction && (direction === 'undo' ? previous.previous : previous.version)
  const options = restore
    ? editSchema.parse(await read(join(dir, 'v' + restore, 'options.json')))
    : scene
      ? editSchema.parse({ ...published, liteScene: scene.code })
      : args.gesture
        ? manualOptions(s, selected, args.gesture, inserted)
        : scopedOptions(s, selected, args.edits)
  // Scene and stacking edits are metadata operations. Preserve every frame,
  // placement and cue verbatim, including plans made by older Studio builds.
  const orderOnly = reorder || previous?.action === 'reorder'
  const sceneOnly = !!scene || previous?.action === 'scene'
  const next = orderOnly || sceneOnly ? { ...edit } : resolvePlan(analysis, s.library, options)
  if (sceneOnly) {
    if (options.liteScene !== undefined) next.liteScene = options.liteScene
    else delete next.liteScene
  }
  if (orderOnly) {
    if (options.trackOrder) next.trackOrder = options.trackOrder
    else delete next.trackOrder
  }
  if (!direction && !args.gesture && !scene) checkPlan(s, next, selected, args.edits)
  if (args.gesture && equal(edit, next)) throw Error('片段未变化')
  const edits = reorder
    ? []
    : args.gesture
      ? [{ id: inserted ?? selected.items[0].clip, values: {} }]
      : args.edits
  const changed = direction
    ? previous.changed
    : scene
      ? scene.targets.map((t) => t.clip)
      : edits.map((e) => e.id)
  const at = orderOnly
    ? undefined
    : direction
      ? previous.at
      : scene
        ? scene.at
        : (args.gesture?.at ??
          Math.min(...selected.items.filter((i) => changed.includes(i.clip)).map((i) => i.timeline.start)))
  if (edits?.some((e) => e.values.all)) {
    for (const [index, c] of next.captions.entries()) {
      const id = 'caption-' + index
      if (!equal(edit.captions[index], c) && !changed.includes(id)) changed.push(id)
    }
  }
  const targets = insert
    ? [
        {
          clip: inserted,
          track: insert.track,
          at,
          start: at,
          end: at + insert.frames,
          operation: 'place',
          pickup: insert.asset,
        },
      ]
    : (scene?.targets ?? editTargets(p, selected, edits, previous))
  const change = {
    token: randomUUID(),
    past,
    future,
    author,
    direction,
    ...(orderOnly ? { action: 'reorder' } : {}),
    ...(sceneOnly ? { action: 'scene', by: scene?.actor, note: scene?.note } : {}),
    targets:
      direction || manual
        ? targets.map((t) => ({
            ...t,
            actor: direction === 'undo' ? '撤销' : direction === 'redo' ? '重做' : '手动编辑',
            label: '',
          }))
        : targets,
    project: p.id,
    version,
    baseVersion,
    previous: p.version,
    at,
    changed,
    undo: direction === 'undo',
    fingerprint: fingerprint(options),
  }
  const check = async () => {
    if (selected) await verifySelection(args, manual)
    if (scene?.selectionId && (await studioSelection(scene.selectionId)).selectionId !== scene.selectionId)
      throw Error('选区已变化，请重新读取')
    const latest = await studio()
    if (latest.dir !== dir || latest.p.version !== p.version) throw changedOnDisk()
  }
  await persist(
    ctx,
    { before, files },
    check,
    { ...manifest, version, draft: true, baseVersion },
    options,
    next,
    change
  )
  return {
    project: p.id,
    status: 'ready',
    draft: true,
    baseVersion,
    version,
    targetVersion: version,
    ...(inserted ? { inserted } : {}),
    ...(orderOnly ? { trackOrder: trackOrder(next.trackOrder) } : {}),
    changed,
    at,
    author,
    direction,
  }
}
