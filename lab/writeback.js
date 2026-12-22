// Studio owns rendering and version creation. The panel never writes over project files.
import { gesture, manualOptions, historyStep } from './manual.js'
import { activeReports, editTargets, renderActivity } from './activity.js'
import { spawn } from 'node:child_process'
import { randomUUID, createHash } from 'node:crypto'
import { readFile, mkdir, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { isDeepStrictEqual as equal } from 'node:util'
import { z } from 'zod'
import { studioRecord } from '../lib/studio-link.mjs'
import { editSchema, cueArt } from '../lib/options.js'
import { primaryOf, adjustLayers } from '../public/multitrack.js'
import { editSubtitle, retimeSubtitles } from '../public/changes.js'
import { studio, studioSelection, save } from './studio.js'

const read = async (file) => JSON.parse(await readFile(file, 'utf8'))
const fingerprint = (options) =>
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
  const options = structuredClone(s.published),
    used = new Set()
  for (const { id, values } of edits) {
    const i = selected.items.find((x) => x.clip === id)
    if (!i || used.has(id) || i.locked) throw Error('请只修改选中且未锁定的片段，每项提交一次')
    used.add(id)
    const full =
      i.timeline.start === i.clipBounds.start && i.timeline.endExclusive === i.clipBounds.endExclusive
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
      only(values, ['music'])
      options.music = values.music
    } else throw Error('当前工具不支持单独修改此对象或范围')
  }
  if (
    options.primary &&
    edits.some((e) => selected.items.some((i) => i.clip === e.id && i.trackId === 'v1'))
  )
    retimeSubtitles(options, s.edit, options.primary)
  return editSchema.parse(options)
}
async function request(dir, id, route = 'state', data, brief = false) {
  const { url } = await studioRecord(dirname(dir))
  const res = await fetch(
    new URL(route + '?id=' + encodeURIComponent(id) + (brief ? '&brief=1' : ''), url),
    {
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      ...(data
        ? {
            method: 'POST',
            headers: { 'X-Cocut': '1', 'Content-Type': 'application/json' },
            body: JSON.stringify(data),
          }
        : {}),
    }
  )
  const value = await res.json()
  if (!res.ok) throw Error(value.error || 'Studio 请求失败')
  return value
}
const offline = (e) => e.code === 'ENOENT' || e.cause?.code === 'ECONNREFUSED'
async function connected(ctx, start) {
  const { dir, p } = ctx
  try {
    return await request(dir, p.id, 'state', undefined, !start)
  } catch (e) {
    if (!offline(e)) throw e
    if (!start) return null
  }
  const child = spawn(
    process.execPath,
    [
      join(import.meta.dirname, '../bin/cocut.js'),
      'studio',
      '--root',
      dirname(dirname(dir)),
      '--out',
      dirname(dir),
      '--resume',
      p.id,
    ],
    { detached: true, stdio: 'ignore', env: { ...process.env, COCUT_LAB_PANEL: '1' } }
  )
  child.unref()
  for (let i = 0; i < 120; i++) {
    await wait(150)
    try {
      const s = await request(dir, p.id)
      if (s.status !== 'working') return s
    } catch (e) {
      if (!offline(e)) throw e
    }
    if (child.exitCode !== null) break
  }
  throw Error('无法恢复当前 Studio 工程')
}
async function receipt(ctx) {
  const { cache, dir, p } = ctx
  try {
    const change = await read(join(cache, 'change.json'))
    if (
      change.project === p.id &&
      change.version === p.version &&
      change.previous === p.version - 1 &&
      change.fingerprint === fingerprint(await read(join(dir, 'v' + p.version, 'options.json')))
    )
      return change
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
}
export async function studioStatus(project) {
  const ctx = await studio(),
    { p } = ctx
  if (project && project !== p.id) throw Error('工程已切换')
  const s = await connected(ctx, false)
  const change = await receipt(ctx)
  const busy = s?.status === 'working'
  const last = busy ? s.events?.at(-1) : null
  const progress = last?.action === 'render' ? last.label : undefined
  const agents = await activeReports(ctx)
  if (busy) {
    const pending =
      s.renderToken &&
      (await read(join(dirname(ctx.cache), 'v' + (p.version + 1), 'change.json')).catch(() => null))
    const tracked =
      pending &&
      pending.token === s.renderToken &&
      pending.project === p.id &&
      pending.previous === p.version
    agents.unshift(...renderActivity(p, last, tracked ? pending.targets : []))
  }
  return {
    project: p.id,
    version: p.version,
    stamp: p.id + '-v' + p.version,
    status: busy ? 'rendering' : s?.status === 'error' ? 'error' : 'ready',
    progress,
    agents,
    error: s?.error || undefined,
    undo: !!(change?.past?.length ?? (change && !change.undo)),
    redo: !!(change?.future?.length ?? change?.undo),
    direction: change?.direction,
    author: change?.author,
    at: change?.at,
    changed: change?.changed,
  }
}
async function verifySelection(args) {
  const selected = await studioSelection()
  if (
    !selected.items.length ||
    selected.selectionId !== args.selectionId ||
    selected.project !== args.project ||
    selected.version !== args.version
  )
    throw Error('选区已变化或过期，请重新拖选')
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

const direct = z.object({ ...base, selectionId: z.string().uuid(), gesture }).strict()
export const submitManual = (input) => commitStudio(input, 'manual')
export async function commitStudio(input, mode = 'ai') {
  const direction = mode === true || mode === 'undo' ? 'undo' : mode === 'redo' ? 'redo' : undefined
  const manual = mode === 'manual'
  const args = (direction ? versionSchema : manual && input.gesture ? direct : editInput).parse(input)
  const ctx = await studio(),
    { dir, p, cache } = ctx
  if (args.project !== p.id || args.version !== p.version) throw Error('工程或版本已变化，请重新选择')
  const lock = join(cache, 'writing')
  await mkdir(cache, { recursive: true })
  try {
    await mkdir(lock)
  } catch (e) {
    if (e.code === 'EEXIST') throw Error('已有修改正在提交')
    throw e
  }
  try {
    const selected = direction ? null : await verifySelection(args)
    const current = await receipt(ctx)
    const version = p.version + 1
    const { past, future, step } = historyStep(current, direction, version)
    const previous =
      step &&
      (await receipt({ ...ctx, cache: join(dirname(cache), 'v' + step), p: { ...p, version: step } }))
    if (direction && !previous) throw Error('历史版本不一致，请刷新工程')
    const author = direction ? previous.author || 'ai' : manual ? 'user' : 'ai'
    const s = await connected(ctx, true)
    if (
      s.id !== p.id ||
      s.version !== p.version ||
      s.status === 'working' ||
      !s.published ||
      s.pending?.length
    )
      throw Error('Studio 正忙、版本不一致或有待处理的提案')
    if (fingerprint(s.published) !== fingerprint(await read(join(dir, 'v' + p.version, 'options.json'))))
      throw Error('当前工程已变化，请重新读取最新版本')
    const restore = direction && (direction === 'undo' ? previous.previous : previous.version)
    const options = restore
      ? await read(join(dir, 'v' + restore, 'options.json'))
      : args.gesture
        ? manualOptions(s, selected, args.gesture)
        : scopedOptions(s, selected, args.edits)
    const body = { options, version: s.version, revision: s.revision }
    const plan = await request(dir, p.id, 'preview', body)
    if (!direction && !args.gesture) checkPlan(s, plan, selected, args.edits)
    if (args.gesture && equal(s.edit, plan)) throw Error('片段未变化')
    const edits = args.gesture ? [{ id: selected.items[0].clip, values: {} }] : args.edits
    const changed = direction ? previous.changed : edits.map((e) => e.id)
    const at = direction
      ? previous.at
      : (args.gesture?.at ??
        Math.min(...selected.items.filter((i) => changed.includes(i.clip)).map((i) => i.timeline.start)))
    if (edits?.some((e) => e.values.all)) {
      for (const [index, c] of plan.captions.entries()) {
        const id = 'caption-' + index
        if (!equal(s.edit.captions[index], c) && !changed.includes(id)) changed.push(id)
      }
    }
    const targets = editTargets(p, selected, edits, previous)
    const change = {
      token: randomUUID(),
      past,
      future,
      author,
      direction,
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
      previous: s.version,
      at,
      changed,
      undo: direction === 'undo',
      fingerprint: fingerprint({ ...options, ...(plan.layers ? { layers: plan.layers } : {}) }),
    }
    if (!direction) await verifySelection(args)
    const latest = await studio()
    if (latest.dir !== dir || latest.p.version !== p.version) throw Error('版本已更新，请重新读取选区')
    const file = join(dirname(cache), 'v' + version, 'change.json')
    await save(file, change)
    await request(dir, p.id, 'render', { ...body, renderToken: change.token, history: restore })
    return {
      project: p.id,
      status: 'rendering',
      version: s.version,
      targetVersion: version,
      changed,
      at,
      author,
      direction,
    }
  } finally {
    await rm(lock, { recursive: true, force: true })
  }
}
