// Rebuild the README assets with the same saved-version renderer as Studio.
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { studio } from '../lib/studio.js'
import { sample } from '../lib/options.js'
import { playback } from '../lib/playback.js'
import { encode } from '../lib/media.js'
const root = await mkdtemp(join(tmpdir(), 'cocut-preview-'))
try {
  const app = await studio({ root, mediaRoot: root, initial: { ...(await sample()), extras: true } })
  const job = app.active
  try {
    await job.done
  } finally {
    app.close()
  }
  if (job.error) throw Error(job.error)
  const result = await playback(job.dir)
  await mkdir('docs', { recursive: true })
  await mkdir('dev', { recursive: true })
  await copyFile(result.mp4, 'dev/cocut-preview.mp4')
  await encode([
    '-ss',
    (Number(process.env.COCUT_COVER_FRAME) || 304) / 30,
    '-i',
    result.mp4,
    '-frames:v',
    1,
    '-q:v',
    2,
    'docs/studio.jpg',
  ])
  await encode([
    '-i',
    result.mp4,
    '-vf',
    'fps=15,scale=880:-2:flags=lanczos,setpts=0.7*PTS,split[a][b];[a]palettegen=stats_mode=diff:max_colors=196[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle',
    '-loop',
    0,
    '-an',
    'docs/workbench.gif',
  ])
  console.log({ ...result, mp4: 'dev/cocut-preview.mp4' })
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
}
