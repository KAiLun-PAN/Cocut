import { z } from 'zod'
import { run } from './media.js'
import { fileURLToPath } from 'node:url'
import { readFile, stat } from 'node:fs/promises'
export const segment = z
  .object({
    start: z.number().nonnegative(),
    end: z.number().positive(),
    reason: z.string().max(300).optional(),
  })
  .strict()
export const editSchema = z
  .object({
    mode: z.enum(['speech', 'manual', 'montage']).optional(),
    pace: z.enum(['gentle', 'balanced', 'tight']).optional(),
    target: z.number().min(1).max(14400).optional(),
    dedupe: z.boolean().optional(),
    scriptCorrections: z.boolean().optional(),
    burn: z.boolean().optional(),
    restore: z.array(z.string().max(80)).max(500).optional(),
    protect: z.array(segment).max(500).optional(),
    cuts: z.array(segment).max(500).optional(),
    edits: z.record(z.string().regex(/^[1-9]\d{0,4}$/), z.string().max(1000)).optional(),
  })
  .strict()
export const transcribe = async (path, signal) =>
  JSON.parse(
    await run(
      'uv',
      [
        'run',
        '--no-project',
        '--python',
        '3.11',
        '--with',
        'faster-whisper==1.2.1',
        'python',
        fileURLToPath(new URL('./transcribe.py', import.meta.url)),
        path,
        '--json',
      ],
      { signal }
    )
  )
export async function subtitleFile(path) {
  const s = await stat(path)
  if (!s.isFile() || s.size > 2000000) throw Error('Expected SRT file below 2 MB')
  return readFile(path, 'utf8')
}
export async function sample() {
  const base = new URL('../examples/first-light.mp4', import.meta.url)
  return {
    path: fileURLToPath(base),
    name: '山色初晓 · First Light',
    subtitle: await subtitleFile(new URL('first-light.srt', base)),
    options: { dedupe: true, burn: true, pace: 'balanced', mode: 'speech' },
    demo: true,
  }
}
