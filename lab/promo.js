// The sample a new user sees: CoCut's own question-and-answer film, laid out
// as the timeline it was cut on. Shots, titles, music and every sound stay
// separate, so each one can be picked and changed.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { editSchema } from '../lib/options.js'

const file = (name) => fileURLToPath(new URL('../examples/qa/' + name, import.meta.url))
const timeline = JSON.parse(await readFile(file('timeline.json'), 'utf8'))
export const promo = { name: timeline.name, path: file('promo.mp4') }

// Brings the film's material into the project's media bin and returns the
// edit that puts it back together.
export async function promoEdit(library) {
  const assets = new Map()
  const ingest = async (name, path) => {
    if (!assets.has(path)) {
      const item = library.create(name, 'sample')
      assets.set(path, item)
      await library.ingest(item, file(path))
    }
    return assets.get(path).id
  }
  const layers = []
  const place = async (row, id, track, path, name = row.name) =>
    layers.push({
      id,
      track,
      asset: await ingest(name, path),
      from: 0,
      at: row.at ?? 0,
      frames: row.frames,
      ...(row.gain != null ? { gain: row.gain } : {}),
    })
  await place(timeline.music, 'music', 'a2', 'music.m4a')
  for (const [i, row] of timeline.sounds.entries())
    await place(row, 'sound-' + (i + 1), 'a3', 'sounds/' + row.file + '.m4a')
  // The scene draws each title. The still only labels it on the timeline.
  for (const [i, row] of timeline.titles.entries())
    await place(row, row.id, 'v2', 'titles/' + (i + 1) + '.png')
  return editSchema.parse({
    mode: 'manual',
    style: 'plain',
    voice: 'keep',
    music: 'off',
    sfx: false,
    camera: 'fixed',
    primary: timeline.shots.map(({ id, at, frames }) => ({ id, from: at, to: at + frames })),
    layers,
    liteScene: await readFile(file('titles.scene.js'), 'utf8'),
  })
}
