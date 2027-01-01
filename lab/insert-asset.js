import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { atomicJson, Library, readJSON, under } from '../lib/library.js'
import { fps } from './web/core.js'

async function fingerprint(src) {
  const info = await lstat(src, { bigint: true })
  if (!info.isFile() || !info.size) throw Error('素材不可用')
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
}

// A file dropped from the computer is a real, visible bin item. The
// transport has already staged a private copy with a validated extension.
export async function importBinFile(s, name, src) {
  return importSource(s, { name }, src, await fingerprint(src))
}

// Import a snapshot using the regular Studio decoder, thumbnail and audio
// analysis. Its intermediate "processing" library stays in the staging area.
async function importSource(s, asset, src, stamp, key) {
  if (s.library.items.length >= 300) throw Error('素材库已满，最多 300 项')
  const stage = await mkdtemp(join(s.dir, '.insert-'))
  const library = new Library({ dir: stage, id: s.p.id, notify() {} })
  try {
    const entry = library.create(asset.name || basename(src), asset.id === 'score' ? 'generated' : 'local')
    const copy = join(stage, 'input' + extname(src))
    // On APFS this is a copy-on-write clone. Never rename or hard-link the
    // user's original, even if it and the library live on the same device.
    await copyFile(src, copy, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    await library.ingest(entry, copy, { uploaded: true })
    if ((asset.kind && entry.kind !== asset.kind) || (await fingerprint(src)) !== stamp)
      throw Error('素材已变化，请重新选择')
    const media = join(s.dir, 'media')
    await mkdir(media, { recursive: true })
    const target = join(await under(await realpath(s.dir), 'media'), entry.id)
    const item = {
      ...entry,
      ...(asset.id ? { insertSource: asset.id, insertKey: key } : {}),
      path: join(target, basename(entry.path)),
      thumb: join(target, basename(entry.thumb)),
    }
    const manifest = join(s.dir, 'library.json')
    const next = { ...s.library, items: [...s.library.items, JSON.parse(JSON.stringify(item))] }
    // Another Studio process may be inserting a different virtual asset
    // concurrently. Only serialize the final compare and publish, not FFmpeg.
    const lock = join(media, '.insert-lock')
    await mkdir(lock).catch((e) => {
      if (e.code === 'EEXIST') throw Error('素材库正在更新，请重新选择')
      throw e
    })
    try {
      if (!isDeepStrictEqual(await readJSON(manifest), s.library)) throw Error('素材库已变化，请重新选择')
      await rename(dirname(entry.path), target)
      try {
        await atomicJson(manifest, next)
      } catch (e) {
        await rm(target, { recursive: true, force: true })
        throw e
      }
    } finally {
      await rm(lock, { recursive: true, force: true })
    }
    s.library = next
    return item
  } finally {
    library.close()
    await rm(stage, { recursive: true, force: true })
  }
}

// Main footage and generated music are virtual bin entries. Secondary lanes
// must reference a durable UUID and revision so export can resolve them later.
export async function prepareInsertAsset(s, op) {
  if (op.type !== 'insert') return op
  const audio = op.track === 'a2' || op.track === 'a3'
  if (
    !(op.asset === 'main' && (audio || op.track === 'v2' || op.track === 'v3')) &&
    !(op.asset === 'score' && audio)
  )
    return op
  const asset = s.p.assets.find((a) => a.id === op.asset)
  const input = asset && s.files.get(asset.file)
  if (!input) throw Error('找不到插入素材，请重新选择')
  if (audio && asset.id === 'main' && !asset.audio) throw Error('原片不含音频')
  // Soundtrack names are hashes of music, cue timing and length. The same
  // score may live in an export today and a regenerated cache tomorrow.
  const namedScore = asset.id === 'score' && /^score-[a-f0-9]{64}\.wav$/.test(asset.file)
  const materialize = () => (input.ensure ? input.ensure() : input.src)
  const src = namedScore ? undefined : await materialize()
  const stamp = src && (await fingerprint(src))
  const key = createHash('sha256')
    .update(asset.id + ':' + (namedScore ? asset.file : stamp))
    .digest('hex')
  let item = s.library.items.find(
    (m) => m.insertSource === asset.id && m.insertKey === key && m.revision === 1
  )
  if (!item) {
    const path = src ?? (await materialize())
    item = await importSource(s, asset, path, stamp ?? (await fingerprint(path)), key)
  }
  const id = item.id + '-v' + item.revision
  if (!s.p.assets.some((a) => a.id === id)) {
    s.p.assets.push({
      id,
      studioId: item.id,
      revision: item.revision,
      insertSource: asset.id,
      name: item.name,
      kind: item.kind,
      type: item.kind,
      audio: item.audio,
      file: id + extname(item.path),
      poster: id + '.thumb.jpg',
      frames: Math.round(item.duration * fps(s.p.rate)),
    })
  }
  return { ...op, asset: id }
}
