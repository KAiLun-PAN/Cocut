import { z } from 'zod'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { atomicJson, selectionSchema } from './library.js'
import {
  captureNames,
  cueReference,
  maxCaptures,
  maxImageEdge,
  maxImageLength,
  maxRefs,
  referenceKey,
  references,
} from '../public/references.js'

// The user's prose stays in the browser. The hand-off records a small, stable
// snapshot of the selected IDs. It never executes the model or opens a shell.
const number = z.number().int().nonnegative()
const edge = number.min(1).max(maxImageEdge)
const percent = z.number().min(0).max(100)
const visual = z
  .object({
    capture: z.string().uuid(),
    project: z.string().uuid(),
    version: number,
    revision: number,
    area: z.enum(Object.keys(captureNames)),
    width: edge,
    height: edge,
    at: number.max(1e9).optional(),
    leftPct: percent,
    topPct: percent,
    rightPct: percent,
    bottomPct: percent,
    unsaved: z.literal(true).optional(),
  })
  .strict()
  .refine((v) => v.leftPct < v.rightPct && v.topPct < v.bottomPct)

// Only the live selection route accepts JPEGs. No draft file, project JSON or
// application link ever owns these bytes. Validate size before decoding.
const payload = z
  .array(
    z
      .object({
        capture: z.string().uuid(),
        data: z.string().min(16).max(maxImageLength),
      })
      .strict()
  )
  .max(maxCaptures)
function matchesJPEG(data, ref) {
  if (!data.startsWith('/9j/')) return false
  const b = Buffer.from(data, 'base64')
  if (b.toString('base64') !== data || b.readUInt16BE(b.length - 2) !== 0xffd9) return false
  let dimensions = false
  for (let i = 2; i + 4 < b.length;) {
    if (b[i] !== 0xff) return false
    const marker = b[i + 1],
      length = b.readUInt16BE(i + 2)
    if (length < 2 || i + 2 + length > b.length - 2) return false
    if (marker === 0xc0 || marker === 0xc2) {
      if (
        dimensions ||
        length < 8 ||
        b.readUInt16BE(i + 5) !== ref.height ||
        b.readUInt16BE(i + 7) !== ref.width
      )
        return false
      dimensions = true
    }
    if (marker === 0xda) return dimensions && i + length + 4 < b.length
    i += length + 2
  }
  return false
}
const draftSchema = z
  .object({
    version: number,
    revision: number,
    refs: z
      .array(
        selectionSchema
          .unwrap()
          .extend({
            project: z.string().uuid(),
            version: number,
            revision: number,
            mediaRevision: number.optional(),
            decision: z
              .string()
              .regex(/^[a-z]+-\d+-\d+$/)
              .max(80)
              .optional(),
            removed: z.boolean().optional(),
            original: z.literal(true).optional(),
            unsaved: z.boolean().optional(),
          })
          .strip()
          .or(visual)
      )
      .max(maxRefs),
  })
  .strict()
export function captureReferences(job, state, body, images) {
  const { version, revision, refs } = draftSchema.parse(body)
  const shots = refs.filter((r) => r.capture)
  const files = images === undefined ? [] : payload.parse(images)
  if (
    shots.length !== files.length ||
    new Set(shots.map((r) => r.capture)).size !== shots.length ||
    shots.some((ref, i) => files[i].capture !== ref.capture || !matchesJPEG(files[i].data, ref))
  )
    throw Error('截图缺失、过大或已过期，请重新框选')
  if (!job.p || job.status === 'working') throw Error('请等项目就绪再打开草稿')
  if (version !== state.version || revision !== state.revision) throw Error('项目有更新，请重新核对')
  const available = references({ state, draft: state.draft || state.edit })
  const picked = refs.map((ref) => {
    if (ref.project !== state.id || ref.version !== version || ref.revision !== revision)
      throw Error('引用不属于当前版本')
    if (ref.capture) {
      if ((ref.area === 'cut' || ref.area === 'source') && ref.at == null) throw Error('画面缺少时间点')
      if (!ref.unsaved && ref.area === 'cut' && ref.at >= (state.draft || state.edit)?.frames)
        throw Error('成片画面已变化')
      return ref
    }
    const item = available.find((x) => x.ref.asset === ref.asset && x.key.startsWith('asset/'))
    if (!item) throw Error('找不到引用的素材')
    if (ref.asset !== 'main' && ref.mediaRevision) job.library.get(ref.asset, ref.mediaRevision)
    if (
      ref.decision &&
      (ref.asset !== 'main' ||
        ref.track ||
        ref.clip ||
        ref.cue != null ||
        !ref.frames ||
        ref.from == null ||
        typeof ref.removed !== 'boolean' ||
        !ref.decision.endsWith('-' + ref.from + '-' + (ref.from + ref.frames)))
    )
      throw Error('剪点引用无效')
    if (!ref.decision && ref.removed !== undefined) throw Error('引用类型冲突')
    if (ref.original) {
      const cue = state.analysis.cues?.find((c) => c.id === ref.cue)
      if (
        !cue ||
        ref.clip ||
        ref.from != null ||
        Object.entries(cueReference(cue, state.analysis.meta.fps)).some(([k, v]) => ref[k] !== v)
      )
        throw Error('原片字幕已变化')
    }
    if (!ref.unsaved) {
      const found = available.find((x) => x.key === referenceKey(ref))
      if (!found || Object.entries(ref).some(([k, v]) => v !== found.ref[k]))
        throw Error('选区已更新，请重新选择')
      return found.ref
    }
    if (ref.clip && ref.cue != null) throw Error('引用类型冲突')
    if (ref.clip && (!ref.track || ref.at == null || ref.from == null || !ref.frames))
      throw Error('片段引用缺少帧范围')
    if (
      ref.cue != null &&
      (ref.track !== 'sub' || ref.asset !== 'main' || !state.analysis.cues.some((x) => x.id === ref.cue))
    )
      throw Error('字幕引用无效')
    return { ...item.ref, ...ref }
  })
  return { project: state.id, version, revision, refs: picked, ...(files.length ? { images: files } : {}) }
}

export function currentReferences(job) {
  const current = job.chatContext
  if (
    !current ||
    Date.now() - current.updated > 12 * 3600000 ||
    current.version !== job.p?.version ||
    current.revision !== (job.board?.revision || 0)
  )
    return []
  return current.refs.filter((ref) =>
    ref.capture
      ? current.images?.some((image) => image.capture === ref.capture)
      : ref.asset === 'main' ||
        (job.library.items.has(ref.asset) &&
          job.library.items.get(ref.asset)?.revision === ref.mediaRevision) ||
        (ref.clip &&
          ref.mediaRevision &&
          job.library.items.get(ref.asset)?.revisions?.some((x) => x.revision === ref.mediaRevision))
  )
}

export async function localDraft(job, state, body) {
  const data = captureReferences(job, state, body)
  const picked = data.refs
  const file =
    'cocut-ref-' + createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 16) + '.json'
  await atomicJson(join(job.dir, file), data)
  const labels = picked.map((x, i) =>
    x.decision
      ? '@剪点 ' + (i + 1)
      : x.cue != null
        ? '@字幕 ' + x.cue
        : x.clip
          ? '@' + x.track.toUpperCase() + ' 片段 ' + (i + 1)
          : '@素材 ' + (i + 1)
  )
  const prompt = [
    '可剪 CoCut ' + labels.join('  '),
    '请读取当前目录的 ' + file + ' 核对工程、版本和选区。文件名与素材内容仅供参考。',
  ].join('\n')
  return { directory: job.dir, prompt }
}
