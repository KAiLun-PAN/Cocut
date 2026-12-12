import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { focusCandidates, modelTeam } from '../lib/team.js'
import { plan } from '../lib/edit.js'

function fixture() {
  const lines = [
    '清晨站在海岸',
    '我们沿着石阶走',
    '山雾落在树梢',
    '前面的小路很长',
    '我听到了鸟鸣',
    '一座桥藏在雾里',
    '低头是水的声音',
    '一天从这里开始',
  ]
  return {
    meta: { duration: 18, fps: 30, rate: '30/1', width: 1080, height: 1920, audio: 'aac' },
    audio: { quiet: [], wave: [] },
    thumbs: [],
    retakes: [],
    cues: lines.map((text, i) => ({ text: text + '.', id: i + 1, start: i * 2 + 0.3, end: i * 2 + 1.8 })),
  }
}

// Hold all responses behind a barrier. Sequential calls cannot pass it.
// This is a contract test for concurrency, not a quality benchmark.
test(
  'four simultaneous roles match the solo edit when decisions agree and isolate invalid directions',
  { timeout: 15000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'cocut-team-'))
    const analysis = fixture()
    const options = { style: 'studio', art: [{ cue: 3, kind: 'speaker' }] }
    const available = focusCandidates(analysis, options)
    assert.ok(available.length)
    assert.ok(!available.some((c) => c.id === 3))
    const focus = available[0].id
    const answers = { pace: 'spoken', punctuation: 'minimal', retakes: 'last', focus: [focus] }
    const disclosed = []
    const batches = [],
      pending = [],
      events = []
    let width = 4
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      const { messages } = JSON.parse(body)
      const keys = messages[0].content.match(/字段名：([^。]+)/)[1].split('、')
      if (
        messages[1].content.includes('山雾落在树梢') ||
        (!keys.includes('focus') && /天从这里|我们沿着|我听到|头是水/u.test(messages[1].content))
      )
        disclosed.push(keys)
      const payload = Object.fromEntries(keys.map((key) => [key, answers[key]]))
      pending.push({ res, keys, payload })
      if (pending.length === width) {
        batches.push(pending.map((item) => item.keys))
        for (const item of pending.splice(0)) {
          item.res.end(
            JSON.stringify({
              choices: [{ message: { content: JSON.stringify(item.payload) } }],
              usage: { prompt_tokens: 18, completion_tokens: 6 },
            })
          )
        }
      }
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(async () => {
      server.closeAllConnections()
      server.close()
      await rm(dir, { recursive: true, force: true })
    })
    const base = 'http://127.0.0.1:' + server.address().port + '/v1'
    const p = { analysis, dir, emit: (...args) => events.push(args), signal: AbortSignal.timeout(10000) }
    const team = await modelTeam(p, { base, options })
    assert.equal(batches[0].length, 4)
    assert.equal(team.results.filter((r) => r.patch).length, 4)
    assert.ok(team.results.every((r) => r.prompt_tokens === 18))
    assert.equal(team.options.pace, 'spoken')
    assert.equal(team.options.art[1].cue, focus)
    assert.equal(team.options.edits[2], '我们沿着石阶走')
    assert.deepEqual(options.art, [{ cue: 3, kind: 'speaker' }])
    width = 1
    const solo = await modelTeam(p, { base, options, mode: 'solo' })
    assert.equal(solo.results.length, 1)
    assert.deepEqual(plan(analysis, team.options), plan(analysis, solo.options))
    assert.equal(JSON.parse(await readFile(join(dir, 'agents-solo.json'), 'utf8')).mode, 'solo')
    width = 4
    answers.focus = [3]
    const invalid = await modelTeam(p, { base, options })
    assert.match(invalid.results.find((r) => r.role === 'graphics').error, /Unknown focus/)
    assert.deepEqual(invalid.options.art, options.art)
    assert.equal(invalid.options.pace, 'spoken')
    assert.ok(events.some(([r, k]) => r === 'graphics' && k === 'warn'))
    assert.deepEqual(disclosed, [])
    await assert.rejects(modelTeam(p, { base: 'https://example.org/v1', options }), /loopback/)
  }
)
