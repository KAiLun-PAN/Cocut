// A score includes cue sounds. Turning music off must preserve those cues.
// Preview synthesis is CPU-bound; keep it off the Studio request thread.
import { Worker, workerData } from 'node:worker_threads'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, lstat, rename, rm } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { bedOptions } from '../public/soundtrack.js'
import { writeScore } from '../lib/score.js'
import { fps } from './web/core.js'

if (workerData?.job === 'cocut-preview-score') {
  await writeScore(workerData.tmp, ...workerData.args)
}

const jobs = new Map()
async function produce(src, args) {
  const info = await lstat(src).catch((e) => {
    if (e.code !== 'ENOENT') throw e
  })
  if (info) {
    if (!info.isFile()) throw Error('配乐缓存不可用')
    if (info.size === 44 + Math.ceil(args[0] * 48000) * 4) return src
  }
  await mkdir(dirname(src), { recursive: true })
  const tmp = src + '.' + randomUUID()
  try {
    await new Promise((resolve, reject) => {
      const worker = new Worker(new URL(import.meta.url), {
        workerData: { job: 'cocut-preview-score', args, tmp },
        execArgv: [],
      })
      worker.once('error', reject)
      worker.once('exit', (code) => (code ? reject(Error('配乐试听生成失败')) : resolve()))
    })
    await rename(tmp, src)
    return src
  } finally {
    await rm(tmp, { force: true })
  }
}

function track(edit, music) {
  const sounds = edit.storyboard?.sounds ?? []
  if (music === 'off' && !sounds.length) return null
  const args = [edit.frames / fps(edit.rate), sounds, bedOptions(music, !!edit.ambience)]
  const hash = createHash('sha256').update(JSON.stringify(args)).digest('hex')
  return { name: 'score-' + hash + '.wav', args }
}

// All variants have stable URLs across caption and picture edits. No WAV is
// created (or requested for its waveform) while opening or saving the project.
export async function registerSoundtracks({ files, cache, edit, baseEdit, reuse, onReady }) {
  const saved = baseEdit && track(baseEdit, baseEdit.storyboard?.music || 'off')
  const soundtracks = {}
  for (const music of ['talk', 'scenic', 'soul', 'off']) {
    const variant = track(edit, music)
    soundtracks[music] = variant?.name ?? null
    if (!variant) continue
    const { name, args } = variant
    if (saved?.name === name) {
      try {
        await reuse(name)
        continue
      } catch (e) {
        // Legacy projects may not have retained their separate score.wav.
        if (e.code !== 'ENOENT') throw e
      }
    }
    const src = join(dirname(cache), 'soundtracks', name)
    let notified = false
    files.set(name, {
      kind: 'audio',
      src,
      async ensure() {
        if (!jobs.has(src))
          jobs.set(
            src,
            produce(src, args).finally(() => jobs.delete(src))
          )
        await jobs.get(src)
        if (!notified) {
          notified = true
          onReady?.(name, src)
        }
        return src
      },
    })
  }
  return { soundtracks, soundtrack: soundtracks[edit.storyboard?.music || 'off'] }
}
