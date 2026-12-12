// Reuse one analysis and one brief for both model strategies. No source media
// is read and this never publishes a new version or mutates the source project.
import { parseArgs } from 'node:util'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { plan } from '../lib/edit.js'
import { editSchema } from '../lib/options.js'
import { modelTeam } from '../lib/team.js'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    brief: { type: 'string' },
    version: { type: 'string', default: '1' },
    'solo-first': { type: 'boolean' },
  },
})
const dir = positionals[0]
if (!dir || positionals.length !== 1 || !/^[1-9]\d*$/u.test(values.version))
  throw Error('node scripts/compare.js .cocut/<project-id> [--brief "..."] [--version 1] [--solo-first]')
const load = async (...parts) => JSON.parse(await readFile(join(dir, ...parts), 'utf8'))
const analysis = await load('analysis.json')
const options = editSchema.parse(await load('v' + values.version, 'options.json'))
const temp = await mkdtemp(join(tmpdir(), 'cocut-compare-'))
const controller = new AbortController()
process.once('SIGINT', () => controller.abort())
try {
  const p = { dir: temp, analysis, signal: controller.signal, emit: () => {} }
  const order = values['solo-first'] ? ['solo', 'team'] : ['team', 'solo']
  const edits = {},
    passes = {}
  let model,
    valid = true
  for (const mode of order) {
    const report = await modelTeam(p, { options, mode, brief: values.brief })
    model = report.model
    const edit = plan(analysis, report.options)
    const { results } = report
    const failed = results.filter((r) => r.error).map((r) => r.role)
    if (failed.length) valid = false
    const count = (key) =>
      results.every((r) => Number.isInteger(r[key])) ? results.reduce((sum, r) => sum + r[key], 0) : null
    passes[mode] = {
      requests: results.length,
      failed,
      elapsedMs: report.elapsedMs,
      promptTokens: count('prompt_tokens'),
      completionTokens: count('completion_tokens'),
      overlappingCalls:
        results.length > 1 &&
        Math.max(...results.map((r) => r.begin)) < Math.min(...results.map((r) => r.end)),
      frames: edit.frames,
      spans: edit.spans.length,
      cues: edit.captions.length,
      emphasis: edit.storyboard?.scenes.map((s) => s.cue) ?? [],
    }
    edits[mode] = edit
  }
  const same = (get) => isDeepStrictEqual(get(edits.solo), get(edits.team))
  console.log(
    JSON.stringify(
      {
        model,
        order,
        passes,
        match: valid
          ? {
              cuts: same((e) => e.spans.map(({ from, to, at }) => [from, to, at])),
              captions: same((e) => e.captions),
              storyboard: same((e) => e.storyboard),
            }
          : null,
      },
      null,
      2
    )
  )
  if (!valid) process.exitCode = 1
} finally {
  await rm(temp, { force: true, recursive: true })
}
