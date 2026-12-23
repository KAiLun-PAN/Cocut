import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, readFile, writeFile, readdir, stat, rm } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { bedOptions } from '../../public/soundtrack.js'
import { score } from '../../lib/score.js'
import { studio } from '../studio.js'
import { previewPath } from '../preview.js'

const sounds = [{ time: 0.1, type: 'chime', gain: 0.8 }]
const expected = (music, events = sounds) => score(1, events, bedOptions(music))
async function fixture(t, { archive = true, events = sounds, music = 'talk' } = {}) {
  const tmp = await mkdtemp(join(tmpdir(), 'cocut-score-'))
  const dir = join(tmp, '.cocut', randomUUID())
  const original = join(tmp, 'source.mp4')
  const previous = process.env.COCUT_STUDIO_CACHE
  process.env.COCUT_STUDIO_CACHE = join(tmp, 'cache')
  t.after(async () => {
    if (previous == null) delete process.env.COCUT_STUDIO_CACHE
    else process.env.COCUT_STUDIO_CACHE = previous
    await rm(tmp, { recursive: true, force: true })
  })
  const put = (file, obj) => writeFile(join(dir, file), JSON.stringify(obj))
  const meta = { frames: 24, rate: '24/1', width: 320, height: 180 }
  const base = {
    frames: meta.frames,
    rate: meta.rate,
    spans: [{ at: 0, from: 0, to: 24 }],
    storyboard: { music, sounds: events },
  }
  await mkdir(join(dir, 'v1'), { recursive: true })
  await writeFile(original, 'video')
  await put('analysis.json', { meta })
  await put('library.json', { items: [] })
  await put('v1/edit.json', base)
  await put('v1/verification.json', { video: meta })
  await writeFile(join(dir, 'v1', 'cut.mp4'), 'archived')
  if (archive) await writeFile(join(dir, 'v1', 'score.wav'), expected(music, events))
  return async (version, edits) => {
    if (version > 1) {
      await mkdir(join(dir, 'v' + version))
      await put('v' + version + '/edit.json', { ...base, ...edits })
    }
    await put('project.json', {
      path: original,
      size: 5,
      name: '试听',
      version,
      draft: version > 1,
      baseVersion: 1,
    })
    return studio(dir)
  }
}

test('打开、改字幕、切换配乐均不合成；首次试听才生成，跨版本复用原片与缓存', async (t) => {
  const open = await fixture(t)
  const first = await open(1)
  const { soundtracks } = first.p
  assert.equal(first.p.soundtrack, soundtracks.talk)
  assert.equal(new Set(Object.values(soundtracks)).size, 4)
  assert.equal(first.files.get(soundtracks.talk).src, join(first.dir, 'v1', 'score.wav'))
  const originalWave = first.p.assets.find((a) => a.id === 'score').wave
  assert.ok(originalWave?.packed)
  const caption = await open(2, { captions: [{ text: '文字', start: 0.2, end: 0.8 }] })
  assert.deepEqual(caption.p.soundtracks, soundtracks)
  const switched = await open(3, { storyboard: { music: 'soul', sounds } })
  assert.equal(switched.p.soundtrack, soundtracks.soul)
  assert.deepEqual(switched.p.soundtracks, soundtracks)
  const file = switched.files.get(soundtracks.soul)
  const asset = switched.p.assets.find((a) => a.id === 'score')
  assert.equal(asset.file, soundtracks.soul)
  assert.equal(asset.wave, undefined)
  await assert.rejects(stat(dirname(file.src)), { code: 'ENOENT' })
  const [one, two] = await Promise.all([
    previewPath(soundtracks.soul, first),
    previewPath(soundtracks.soul, switched),
  ])
  assert.deepEqual(one, two)
  assert.equal(one.path, file.src)
  assert.equal(one.mime, 'audio/wav')
  assert.deepEqual(await readFile(file.src), expected('soul'))
  assert.deepEqual(await readdir(dirname(file.src)), [soundtracks.soul])
  for (let i = 0; i < 100 && !asset.wave; ++i) await delay(20)
  assert.ok(asset.wave?.packed)
  assert.notDeepEqual(asset.wave, originalWave)
  assert.equal(asset.waveUnavailable, undefined)
  const cached = await stat(file.src)
  assert.equal(await file.ensure(), file.src)
  assert.equal((await stat(file.src)).ino, cached.ino)
  const next = await open(4, { storyboard: { music: 'soul', sounds } })
  assert.deepEqual(next.p.assets.find((a) => a.id === 'score').wave, asset.wave)
  assert.equal(next.files.get(soundtracks.talk).src, first.files.get(soundtracks.talk).src)
})

test('关闭音乐仍播放音效，旧工程无单独配乐文件可延迟生成；时长、音效或增益变化使缓存失效', async (t) => {
  const open = await fixture(t, { archive: false, music: null })
  const first = await open(1)
  const { soundtracks } = first.p
  assert.ok(soundtracks.off)
  const silent = await open(2, { storyboard: { music: 'off', sounds: [] } })
  assert.equal(silent.p.soundtrack, null)
  assert.equal(silent.p.soundtracks.off, null)
  assert.ok(!silent.files.has(soundtracks.off))
  const sfx = await open(3, { storyboard: { sounds } })
  assert.equal(sfx.p.soundtrack, soundtracks.off)
  const file = sfx.files.get(soundtracks.off)
  assert.deepEqual(await readFile(await file.ensure()), expected('off'))
  const adjusted = await open(4, { storyboard: { music: 'talk', sounds: [{ ...sounds[0], time: 0.2 }] } })
  const ambience = await open(5, { ambience: true })
  const shorter = await open(6, { frames: 20 })
  for (const ctx of [adjusted, ambience, shorter]) {
    assert.notEqual(ctx.p.soundtracks.talk, soundtracks.talk)
    assert.notEqual(ctx.p.soundtracks.off, soundtracks.off)
  }
  assert.deepEqual(await readdir(dirname(file.src)), [soundtracks.off])
})
