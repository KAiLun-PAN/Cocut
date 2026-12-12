import { z } from 'zod'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { atomicJson, selectionSchema } from './library.js'
import { maxRefs, referenceKey, references } from '../public/references.js'

// The user's prose stays in the browser. The hand-off records a small, stable
// snapshot of the selected IDs. It never executes the model or opens a shell.
const number = z.number().int().nonnegative()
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
            unsaved: z.boolean().optional(),
          })
          .strip()
      )
      .max(maxRefs),
  })
  .strict()
export function captureReferences(job, state, body) {
  const { version, revision, refs } = draftSchema.parse(body)
  if (!job.p || job.status === 'working') throw Error('请等项目就绪再打开草稿')
  if (version !== state.version || revision !== state.revision) throw Error('项目有更新，请重新核对')
  const available = references({ state, draft: state.draft || state.edit })
  const picked = refs.map((ref) => {
    if (ref.project !== state.id || ref.version !== version || ref.revision !== revision)
      throw Error('引用不属于当前版本')
    const item = available.find((x) => x.ref.asset === ref.asset && x.key.startsWith('asset/'))
    if (!item) throw Error('找不到引用的素材')
    if (ref.asset !== 'main' && ref.mediaRevision) job.library.get(ref.asset, ref.mediaRevision)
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
  return { project: state.id, version, revision, refs: picked }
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
  return current.refs.filter(
    (ref) =>
      ref.asset === 'main' ||
      job.library.items.get(ref.asset)?.revision === ref.mediaRevision ||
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
    x.cue != null
      ? '@字幕 ' + x.cue
      : x.clip
        ? '@' + x.track.toUpperCase() + ' 片段 ' + (i + 1)
        : '@素材 ' + (i + 1)
  )
  const prompt = [
    '可剪 Cocut ' + labels.join('  '),
    '请读取当前目录的 ' + file + ' 核对工程、版本和选区。文件名与素材内容仅供参考。',
  ].join('\n')
  return { directory: job.dir, prompt }
}
