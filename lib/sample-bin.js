// Included, redistributable footage and locally synthesized sound. The sample
// can be edited from a packaged npx install without changing the package.
import { fileURLToPath } from 'node:url'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { encode, inputFlags } from './media.js'
import { plan } from './edit.js'
import { writeScore } from './score.js'

export async function populateSample(job) {
  const { library, p } = job
  const source = new URL('../examples/dawn.js', import.meta.url)
  const dir = join(p.dir, 'example')
  await mkdir(dir, { recursive: true })
  const script = join(dir, 'dawn.mjs')
  const intro = join(dir, 'dawn.mp4')
  const music = join(dir, 'mountains.wav')
  const chime = join(dir, 'bell.wav')
  const still = join(dir, 'ridge.jpg')
  const text = (await readFile(source, 'utf8')).replace(
    /from (['"])(@napi-rs\/canvas|\.\.\/lib\/(?:paint|media)\.js)\1/g,
    (_, q, dep) =>
      'from ' + JSON.stringify(dep.startsWith('.') ? new URL(dep, source).href : import.meta.resolve(dep))
  )
  await writeFile(script, text, { flag: 'wx' })
  const { frames, duration } = plan(p.analysis, job.source.options)
  const rate = p.analysis.meta.fps
  const inside = await library.canLink(dir)
  const ingest = async (name, file, code) => {
    const asset = library.create(name, 'sample')
    return library.ingest(asset, file, { linked: inside && !!code, code: inside ? code : undefined })
  }
  await Promise.all([
    writeFile(intro, await readFile(fileURLToPath(new URL('../examples/dawn.mp4', import.meta.url))), {
      flag: 'wx',
    }),
    encode(
      ['-ss', '3', ...inputFlags, '-i', p.path, '-map', '0:V:0', '-frames:v', '1', '-q:v', '2', still],
      { signal: p.signal }
    ),
    writeScore(music, duration, [], { style: 'scenic', bpm: 84 }),
    writeScore(chime, 1.8, [{ type: 'chime', time: 0.02, note: 76 }], { music: false }),
  ])
  const [clip, , score, fx] = await Promise.all([
    ingest('晨光 · 片头', intro, script),
    ingest('远山', still),
    ingest('山间 · 配乐', music),
    ingest('钟声', chime),
  ])
  const tone = Math.min(frames, Math.round(1.75 * rate))
  return [
    {
      id: 'intro',
      track: 'v2',
      asset: clip.id,
      from: 0,
      at: 0,
      frames: Math.min(frames, Math.round(clip.duration * rate)),
      fit: 'cover',
    },
    { id: 'score', track: 'a2', asset: score.id, from: 0, at: 0, frames, gain: 0.32 },
    {
      id: 'bell',
      track: 'a3',
      asset: fx.id,
      from: 0,
      at: Math.min(frames - tone, Math.round(frames * 0.77)),
      frames: tone,
      gain: 0.58,
      follow: true,
    },
  ]
}
