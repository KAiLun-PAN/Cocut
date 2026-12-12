import { resolveLayers } from '../public/multitrack.js'
import { z } from 'zod'
import { plan, round } from './edit.js'
import { segment, layerList } from './options.js'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const ids = z.array(z.number().int().positive()).max(500)
const changes = z
  .array(z.object({ id: z.number().int().positive(), text: z.string().min(1).max(1000) }).strict())
  .max(500)
const pace = z.enum(['gentle', 'balanced', 'tight'])
const fields = {
  story: { drop: ids },
  sound: { pace },
  captions: { changes },
  picture: { layers: layerList },
  music: { layers: layerList },
  vision: { protect: z.array(segment).max(100) },
  master: { drop: ids, pace, changes },
}
export const roles = Object.keys(fields)
const names = {
  story: '重录取舍',
  sound: '节奏选择',
  captions: '字幕校对',
  master: '单人剪辑',
  vision: '画面保护',
  picture: '素材编排',
  music: '声音设计',
}
export const patchSchema = z
  .object({
    role: z.enum(roles),
    note: z.string().max(320).optional(),
    drop: ids.optional(),
    pace: pace.optional(),
    changes: changes.optional(),
    protect: fields.vision.protect.optional(),
    layers: layerList.optional(),
  })
  .strict()
export function validate(analysis, raw) {
  const { role, note, ...values } = patchSchema.parse(raw)
  const v = z.object(fields[role]).strict().parse(values)
  if (v.layers?.some((layer) => layer.track[0] !== (role === 'picture' ? 'v' : 'a')))
    throw Error('Use picture for video lanes and music for audio')
  for (const id of v.drop || [])
    if (!analysis.retakes.some((r) => r.cue === id)) throw Error('Not a retake candidate: ' + id)
  for (const item of v.changes || []) {
    const old = analysis.cues.find((c) => c.id === item.id)
    if (!old || !item.text.trim() || /[\r\n]/.test(item.text)) throw Error('Invalid cue: ' + item.id)
    // Automatic correction is deliberately limited. The human editor can rewrite a whole line.
    const a = Array.from(old.text.replace(/[\p{P}\s]/gu, '')),
      b = Array.from(item.text.replace(/[\p{P}\s]/gu, ''))
    if (
      a.length !== b.length ||
      a.filter((c, i) => c !== b[i]).length > Math.floor(a.length / 7) ||
      old.text.match(/\d+/g)?.join() !== item.text.match(/\d+/g)?.join()
    )
      throw Error('Large or numeric rewrite refused: ' + item.id)
  }
  for (const r of v.protect || [])
    if (r.end > analysis.meta.duration || r.start >= r.end) throw Error('Protection outside footage')
  return { role, note, ...v }
}
export function merge(analysis, base, patches) {
  const options = structuredClone(base),
    taken = new Set()
  for (const raw of patches) {
    const patch = validate(analysis, raw)
    for (let field of Object.keys(fields[patch.role])) {
      if (field === 'layers') field = patch.role
      if (taken.has(field)) throw Error('Two editors claim ' + field)
      taken.add(field)
    }
    if (patch.layers) {
      const layers = options.layers || []
      if (patch.layers.some((c) => layers.some((p) => p.id === c.id))) throw Error('Layer ID already used')
      options.layers = [...layers, ...patch.layers].sort(
        (a, b) => a.at - b.at || a.track.localeCompare(b.track)
      )
    }
    if (patch.pace) options.pace = patch.pace
    if (patch.drop) {
      options.dedupe = patch.drop.length > 0
      const other = plan(analysis, { dedupe: true }).proposals.filter(
        (r) => r.type === 'retake' && !patch.drop.includes(r.cue)
      )
      options.restore = [...new Set([...(base.restore || []), ...other.map((r) => r.id)])]
    }
    if (patch.changes)
      options.edits = { ...Object.fromEntries(patch.changes.map((c) => [c.id, c.text])), ...base.edits }
    if (patch.protect) options.protect = [...(base.protect || []), ...patch.protect]
  }
  plan(analysis, options)
  return options
}
export function describe(p, patch) {
  const { role } = patch
  const result = []
  if (patch.layers) result.push('从素材库添加 ' + patch.layers.length + ' 段')
  if (patch.drop) result.push('去除 ' + patch.drop.length + ' 处重录')
  if (patch.pace) result.push('节奏 · ' + { tight: '紧凑', gentle: '舒缓', balanced: '自然' }[patch.pace])
  if (patch.changes) result.push('修订 ' + patch.changes.length + ' 句')
  if (patch.protect) result.push('保护 ' + patch.protect.length + ' 个区间')
  const cue = p.analysis.cues.find((c) => c.id === (patch.drop?.[0] || patch.changes?.[0]?.id))
  p.emit(
    role,
    'proposal',
    (patch.layers?.length ? patch.layers[0].at / p.analysis.meta.fps : undefined) ??
      cue?.start ??
      patch.protect?.[0]?.start ??
      p.analysis.audio.quiet[0]?.start ??
      0,
    result.join(' / '),
    { patch }
  )
}
const instructions = {
  story: '如果用户要保留后一次重录、去重，retakes 选 last；如果要保留重复强调，选 both。',
  sound: '根据用户期望的节奏选择 pace：舒缓 gentle，自然 balanced，紧凑 tight。',
  captions:
    '字幕样式 punctuation：中文全角 chinese，原样 verbatim，去句末标点 minimal。中文口播默认 chinese。',
}
const choices = {
  retakes: z.enum(['last', 'both']),
  pace,
  punctuation: z.enum(['chinese', 'verbatim', 'minimal']),
}
const demands = {
  story: ['retakes'],
  sound: ['pace'],
  captions: ['punctuation'],
  master: Object.keys(choices),
}
function interpret(analysis, role, value) {
  const shape = Object.fromEntries(demands[role].map((k) => [k, choices[k]]))
  const v = z.object(shape).strict().parse(value)
  const patch = { role }
  if (v.retakes) patch.drop = v.retakes === 'last' ? analysis.retakes.map((r) => r.cue) : []
  if (v.pace) patch.pace = v.pace
  if (v.punctuation)
    patch.changes = analysis.cues.flatMap(({ id, text }) => {
      const updated =
        v.punctuation === 'minimal'
          ? text.replace(/[。！？，,.!?]+$/u, '')
          : v.punctuation === 'chinese' && /\p{Script=Han}/u.test(text)
            ? text.replace(
                /(?<!\d)[,?!:](?!\d)/g,
                (m) => ({ ',': '，', '?': '？', '!': '！', ':': '：' })[m]
              )
            : text
      return !updated || updated === text ? [] : [{ id, text: updated }]
    })
  return validate(analysis, patch)
}
export async function modelTeam(
  p,
  {
    mode = 'team',
    model = process.env.COCUT_MODEL || 'default_model',
    base = process.env.COCUT_URL || 'http://127.0.0.1:8080/v1',
    brief = '自然流畅，保留后一次重录。',
    options = {},
    signal = p.signal,
  } = {}
) {
  const url = new URL(base.replace(/\/$/, '') + '/chat/completions')
  if (
    url.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password
  )
    throw Error('Models must run on loopback HTTP')
  const { cues, audio, retakes } = p.analysis
  if (!cues.length || cues.length > 160 || JSON.stringify(cues.map((c) => [c.id, c.text])).length > 18000)
    throw Error('Model pass requires a short SRT transcript (1–160 cues, ≤18k characters)')
  const list = mode === 'solo' ? ['master'] : ['story', 'sound', 'captions']
  const start = performance.now()
  const results = await Promise.all(
    list.map(async (role) => {
      const begin = Math.round(performance.now() - start)
      p.emit(role, 'model', 0, '模型开始 · ' + names[role], { mode, model })
      const rule = role === 'master' ? Object.values(instructions).join(' ') : instructions[role]
      const format = demands[role].join('、')
      const structure = JSON.stringify(Object.fromEntries(demands[role].map((k) => [k, '...'])))
      const data = {}
      if (role !== 'sound') data.cues = cues.map((c) => [c.id, c.text])
      if (['master', 'story'].includes(role)) data['候选序号'] = retakes.map((r) => r.cue)
      if (['master', 'sound'].includes(role))
        data['静音时长'] = audio.quiet.slice(0, 80).map((r) => round(r.end - r.start))
      try {
        const response = await fetch(url, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model,
            temperature: 0,
            max_tokens: 48,
            messages: [
              {
                role: 'system',
                content:
                  '给视频剪辑任务做分类。仅输出 JSON。不要复述用户提供的素材数据。字段名：' +
                  format +
                  '。' +
                  rule,
              },
              {
                role: 'user',
                content:
                  '素材：' +
                  JSON.stringify(data) +
                  '\n剪辑要求：' +
                  brief +
                  '\n请返回 ' +
                  format +
                  ' 的 JSON 对象，格式必须是 ' +
                  structure +
                  '，把 ... 换成一个英文选项，禁止使用布尔值，禁止增加字段。',
              },
            ],
          }),
        })
        if (!response.ok) throw Error('Model HTTP ' + response.status)
        const result = await response.json()
        const answer = result.choices[0].message.content
          .trim()
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/, '')
        const decision = JSON.parse(answer)
        const aliases = new Map([
          ['中文全角', 'chinese'],
          ['中文全角标点', 'chinese'],
          ['原样', 'verbatim'],
          ['去句末标点', 'minimal'],
          ['紧凑', 'tight'],
          ['舒缓', 'gentle'],
          ['自然', 'balanced'],
          ['保留两遍', 'both'],
          ['保留后一次', 'last'],
        ])
        for (const key of Object.keys(decision)) decision[key] = aliases.get(decision[key]) ?? decision[key]
        const patch = interpret(p.analysis, role, decision)
        describe(p, patch)
        const { prompt_tokens, completion_tokens } = result.usage || {}
        return {
          role,
          begin,
          end: Math.round(performance.now() - start),
          prompt_tokens,
          completion_tokens,
          decision,
          patch,
        }
      } catch (e) {
        p.emit(role, 'warn', 0, names[role] + '未通过 · 保留原设置')
        return { role, begin, end: Math.round(performance.now() - start), error: e.message.slice(0, 260) }
      }
    })
  )
  signal.throwIfAborted()
  const merged = merge(
    p.analysis,
    options,
    results.flatMap((r) => (r.patch ? [r.patch] : []))
  )
  const report = { mode, model, elapsedMs: Math.round(performance.now() - start), results, options: merged }
  await writeFile(join(p.dir, 'agents-' + mode + '.json'), JSON.stringify(report, null, 2))
  return report
}

// Shared optimistic revision across MCP and the browser. A published version
// always starts a fresh proposal board, even after editing from the browser.
export function board(job) {
  if (!job.p) throw Error('Analysis unavailable')
  if (job.board?.version !== job.p.version)
    job.board = { version: job.p.version, revision: 0, patches: new Map() }
  return job.board
}
export function propose(job, patch, baseVersion, replaceRevision) {
  if (job.status === 'working' || !job.p) throw Error('Wait for analysis or export to finish')
  const b = board(job)
  if (b.version !== baseVersion) throw Error('Stale base version')
  if (b.patches.has(patch.role) && b.revision !== replaceRevision)
    throw Error('Role already submitted. Inspect current revision first.')
  const valid = validate(job.p.analysis, patch),
    next = new Map(b.patches)
  next.set(valid.role, valid)
  const opts = merge(job.p.analysis, job.p.options || job.source.options, [...next.values()])
  const ed = plan(job.p.analysis, opts)
  if (ed.layers?.length) {
    const checked = resolveLayers(
      ed.layers,
      job.library.snapshot().assets,
      ed.frames,
      job.p.analysis.meta.fps
    )
    if (valid.layers) valid.layers = valid.layers.map((c) => checked.find((p) => p.id === c.id))
  }
  b.patches = next
  b.revision++
  describe(job.p, valid)
  return { revision: b.revision, roles: [...next.keys()] }
}
export function proposedOptions(job) {
  const b = board(job)
  const base = job.p.options || job.source.options || {}
  return b.patches.size ? merge(job.p.analysis, base, [...b.patches.values()]) : base
}
