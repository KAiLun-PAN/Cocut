import test from 'node:test'
import assert from 'node:assert/strict'
import { parseSrt, srt, plan, retakes } from '../lib/edit.js'
import { fitWords, retries, align } from '../lib/speech.js'
import { merge, validate } from '../lib/team.js'
import { assemble, sequence } from '../public/sequence.js'
import { timelineXML } from '../lib/xml.js'
import { score } from '../lib/score.js'
import { readFile } from 'node:fs/promises'
const ranges = (...times) => times.map(([start, end]) => ({ start, end }))
function fixture(duration = 12, fps = 25) {
  return {
    meta: { duration, fps, rate: fps + '/1', width: 640, height: 360, audio: 'aac' },
    audio: { quiet: [], wave: [] },
    cues: [],
    retakes: [],
    thumbs: [{ index: 0, time: 0 }],
  }
}
const cue = (id, start, end, text) => ({ id, start, end, text })
test('subtitle reader accepts UTF-8 BOM, CRLF, dot timing, tags and multi-line cues', () => {
  const input = '\uFEFF1\r\n00:00:00.2 --> 00:00:02,150\r\n<b>Hello</b>\r\nworld\r\n'
  const lines = parseSrt(input, 8)
  assert.deepEqual(lines, [cue(1, 0.2, 2.15, 'Hello world')])
  assert.deepEqual(parseSrt(srt(lines), 8), lines)
  for (const invalid of ['fake', '1\n00:00:03,000 --> 00:00:01,000\nHi', '00:00:01,200 --> 00:00:01,500\n'])
    assert.throws(() => parseSrt(invalid, 5))
})
test('short catchphrases, missing audio and an entirely silent file are conservative', () => {
  const a = fixture()
  a.audio.quiet = ranges([0, 12])
  assert.equal(plan(a).frames, 300)
  assert.equal(retakes([cue(1, 0, 1, '好'), cue(2, 2, 3, '好')], () => {}).length, 0)
  assert.equal(plan({ ...a, meta: { ...a.meta, audio: null } }).frames, 300)
})
test('overlapping removals have one frame map, words and locks win', () => {
  const a = fixture()
  a.cues = [cue(1, 6, 8, 'A clock')]
  const ed = plan(a, { cuts: ranges([1, 3], [2, 5], [7, 8], [9, 11]), protect: ranges([10, 11]) })
  assert.deepEqual(
    ed.spans.map((s) => [s.from, s.to, s.at]),
    [
      [0, 25, 0],
      [125, 300, 25],
    ]
  )
  assert.equal(ed.captions[0].start, 2)
  assert.equal(ed.proposals.filter((p) => p.blocked).length, 2)
  assert.throws(() => plan(fixture(), { cuts: ranges([0, 12]) }))
  assert.throws(() => plan(a, { cuts: ranges([-1, 12]) }))
  assert.throws(() => plan(a, { cuts: ranges([2, 13]) }))
})
test('a retake is opt-in, can be restored, and never truncates an unrelated cue', () => {
  const a = fixture()
  a.cues = [cue(1, 0.2, 1, '从山的左边开始'), cue(2, 2, 3, '从山的左边开始！')]
  a.retakes = retakes(a.cues, () => {})
  const ed = plan(a, { dedupe: true })
  assert.equal(plan(a).captions.length, 2)
  assert.equal(ed.captions.length, 1)
  assert.equal(ed.captions[0].id, 2)
  assert.equal(plan(a, { dedupe: true, restore: [ed.proposals[0].id] }).captions.length, 2)
})
test('a spoken reset drops the whole false start, only when the next take matches', () => {
  const cues = ['今天出门', '去找一只小猫', '这句重来', '今天出门', '去找一只小猫咪'].map((s, i) =>
    cue(i + 1, i * 2, i * 2 + 1.55, s)
  )
  const r = retries(cues)
  assert.deepEqual(r.decisions[0].removed, [1, 2, 3])
  assert.deepEqual(retries([cues[0], cues[2], cues[4]]).unresolved, [3])
  const a = { ...fixture(), ...r, retakes: r.decisions }
  assert.equal(plan(a, { dedupe: true }).captions.length, 2)
  assert.equal(plan(a).captions.length, 5)
})
test('script anchors allow a partial retake without losing an original prefix', () => {
  const raw = [cue(1, 0, 2, '现在去买红'), cue(2, 2, 2.9, '这句重来'), cue(3, 3, 5, '买只苹果回家')]
  raw[0].words = [
    { text: '现在去', start: 0, end: 1 },
    { text: '买红', start: 1.1, end: 2 },
  ]
  const r = retries(raw, { script: '现在去买只苹果回家', gaps: ranges([1.02, 1.24]) })
  assert.equal(r.cues[0].text, '现在去')
  assert.deepEqual(r.decisions[0].removed, [4, 2])
  assert.equal(raw[0].text, '现在去买红')
  assert.equal(retries(raw).decisions.length, 0)
})
test('script corrections preserve numbers and negation, mismatched scripts never delete', () => {
  const cues = [cue(1, 0, 1, '看到一只小冒'), cue(2, 1, 2, '房间有17把椅子'), cue(3, 2, 3, '天气很不好')]
  const r = align(cues, '看到一只小猫。房间有19把椅子。天气很是好')
  assert.deepEqual(r.edits, { 1: '看到一只小猫' })
  assert.deepEqual(align(cues, 'Hello').edits, {})
  const head = fitWords([{ ...cues[0], words: [{ start: 0, end: 0.6, text: '看到' }] }], ranges([0, 0.35]))
  assert.equal(head[0].start, 0.315)
})
test('different roles are order independent and edits to numbers are rejected', () => {
  const a = fixture()
  a.cues = [cue(1, 1, 2, '存在10个不同的节点。')]
  const b = { role: 'sound', pace: 'tight' },
    v = { role: 'vision', protect: ranges([1, 2]) }
  assert.deepEqual(merge(a, {}, [v, b]), merge(a, {}, [b, v]))
  assert.throws(() => merge(a, {}, [b, b]), /claim/)
  assert.throws(() => validate(a, { role: 'captions', changes: [{ id: 1, text: '存在11个不同的节点。' }] }))
  assert.throws(() => validate(a, { role: 'story', drop: [999] }))
})
test('120 seeded overlapping timelines reconstruct from split / lift / ripple, with no frame drift', () => {
  let seed = 77843
  const rand = () => {
    seed = (1664525 * seed + 1013904223) >>> 0
    return seed / 2 ** 32
  }
  for (let j = 0; j < 120; j++) {
    const a = fixture(150, [24, 25, 30, 30000 / 1001][j % 4])
    const cuts = Array.from({ length: 20 }, () => {
      const start = rand() * 133
      return { start, end: start + 0.01 + rand() * 4.7 }
    })
    const ed = plan(a, { cuts }),
      seq = sequence(ed, a),
      result = assemble(JSON.parse(JSON.stringify(seq)))
    assert.deepEqual(
      result.spans,
      ed.spans.map(({ from, to, at }) => ({ from, to, at }))
    )
    assert.equal(result.frames, ed.frames)
    const last = result.spans.at(-1)
    assert.equal(last.at + last.to - last.from, ed.frames)
    seq.actions.find((a) => a.op === 'ripple').at++
    assert.throws(() => assemble(seq), /mismatch/)
  }
})
test('montage rejects dialogue, picks legal windows, and respects target budget', () => {
  const a = fixture(33)
  a.thumbs = Array.from({ length: 33 }, (_, time) => ({ time, contrast: 50, light: 110, change: 0 }))
  const ed = plan(a, { mode: 'montage', target: 11 })
  assert.ok(Math.abs(ed.duration - 11) < 0.16)
  a.cues = [cue(1, 1, 4, 'voice')]
  assert.throws(() => plan(a, { mode: 'montage' }))
})
test('XML escapes names and links source spans in NTSC projects', () => {
  const a = fixture(10, 30000 / 1001),
    xml = timelineXML('/tmp/山&海.mp4', a.meta, plan(a))
  assert.match(xml, /山&amp;海/)
  assert.match(xml, /<ntsc>TRUE/)
  assert.match(xml, /<in>0<\/in><out>300/)
})
test('the original score has a valid stereo header, audible transients and repeatable timing', () => {
  const out = score(1, [{ time: 0.33, type: 'tap' }], { music: false })
  assert.equal(out.toString('ascii', 0, 4), 'RIFF')
  assert.equal(out.length, 192044)
  assert.ok(out.subarray(44, 44 + 48000).every((x) => x === 0))
  assert.ok(out.subarray(44 + 63000).some((x) => x !== 0))
  assert.deepEqual(out, score(1, [{ time: 0.33, type: 'tap' }], { music: false }))
})

test('moving or trimming a placed clip preserves other placements and role boundaries', () => {
  const a = fixture()
  const asset = '365dd7bb-825a-46ce-9999-b4cd643dca87'
  const intro = { id: 'intro', track: 'v2', asset, at: 0, from: 5, frames: 50, revision: 3 }
  const bell = {
    id: 'bell',
    track: 'a3',
    asset,
    at: 190,
    from: 3,
    frames: 35,
    follow: true,
    gain: 0.7,
    revision: 1,
  }
  const base = { layers: [intro, bell] }
  const picture = { role: 'picture', adjust: [{ id: 'intro', frames: 42, opacity: 0.6 }] }
  const music = { role: 'music', adjust: [{ id: 'bell', at: 30, gain: 0.5 }] }
  const result = merge(a, base, [picture, music])
  assert.deepEqual(result, merge(a, base, [music, picture]))
  assert.deepEqual(result.layers, [
    { ...intro, frames: 42, opacity: 0.6 },
    { ...bell, at: 30, gain: 0.5 },
  ])
  assert.deepEqual([bell.at, intro.frames], [190, 50])
  const extra = { ...intro, id: 'detail', at: 42 }
  const both = { ...picture, layers: [extra] }
  assert.deepEqual(merge(a, base, [both, music]), merge(a, base, [music, both]))
  assert.throws(() => merge(a, base, [picture, both]), /claim/)
  const attempt = (...adjust) => merge(a, base, [{ role: 'music', adjust }])
  assert.throws(() => attempt({ id: 'intro', at: 5 }), /picture/)
  assert.throws(() => attempt({ id: 'unknown', at: 3 }), /Unknown/)
  assert.throws(() => attempt({ id: 'bell', at: 4 }, { id: 'bell', gain: 0.3 }), /Duplicate/)
  assert.throws(() => attempt({ id: 'bell', opacity: 0 }), /opacity/)
  assert.throws(() => attempt({ id: 'bell', track: 'a2' }))
  assert.throws(() => attempt({ id: 'bell', asset, at: 5 }))
  assert.throws(() => attempt({ id: 'bell', revision: 1, at: 5 }))
  assert.throws(() => attempt({ id: 'bell' }))
  assert.throws(() => attempt({ id: 'bell', at: 0.5 }))
  assert.throws(() => attempt({ id: 'bell', at: 299 }))
  assert.throws(() => attempt({ id: 'bell', frames: 0 }))
  assert.throws(() => merge(a, base, [{ ...music, layers: [{ ...bell, id: 'echo', at: 35 }] }]), /重叠/)
  assert.throws(() => merge(a, base, [{ role: 'picture' }]))
  assert.throws(() => merge(a, base, [{ role: 'sound', pace: 'tight', adjust: music.adjust }]))
  assert.deepEqual([bell.at, bell.gain, intro.frames], [190, 0.7, 50])
})
