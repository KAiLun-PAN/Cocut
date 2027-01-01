import { z } from 'zod'
import { layoutKinds } from '../public/storyboard.js'
import { defaultTrackOrder } from './track-order.js'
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
const clipId = z.string().regex(/^[A-Za-z0-9_-]{1,70}$/)
const frame = z.number().int().min(0).max(1000000)
const gain = z.number().min(0).max(2).optional()
export const primarySchema = z
  .array(z.object({ id: clipId, from: frame, to: frame, gain }).strict())
  .min(1)
  .max(500)
export const layerSchema = z
  .object({
    id: clipId,
    asset: z.string().uuid(),
    revision: z.number().int().positive().optional(),
    track: z.enum(['v2', 'v3', 'a2', 'a3']),
    at: frame,
    from: frame,
    frames: frame,
    follow: z.boolean().optional(),
    fit: z.enum(['cover', 'contain', 'pip']).optional(),
    x: z.number().min(0).max(1).optional(),
    y: z.number().min(0).max(1).optional(),
    scale: z.number().min(0.1).max(1).optional(),
    opacity: z.number().min(0).max(1).optional(),
    gain,
  })
  .strict()
export const layerList = z.array(layerSchema).max(64)
export const cueArt = z
  .object({
    cue: z.number().int().positive(),
    kind: z.enum(layoutKinds),
    title: z.string().trim().min(1).max(72).optional(),
    highlight: z.string().trim().min(1).max(24).optional(),
    lines: z.array(z.string().trim().min(1).max(44)).max(3).optional(),
    seconds: z.number().min(0.45).max(8).optional(),
    hold: z.number().int().min(1).max(6).optional(),
  })
  .strict()
export const artLimit = 150
export const artSchema = z.array(cueArt).max(artLimit)
export const finishFields = {
  style: z.enum(['plain', 'studio', 'captions']).optional(),
  music: z.enum(['off', 'soul', 'scenic', 'talk']).optional(),
  sfx: z.boolean().optional(),
  voice: z.enum(['keep', 'studio']).optional(),
  camera: z.enum(['auto', 'fixed']).optional(),
  art: artSchema.optional(),
}
const position = z
  .object({ x: z.number().min(0).max(1).optional(), y: z.number().min(0).max(1).optional() })
  .strict()
const relativeFrame = z.number().int().min(-5000000).max(5000000)
const subtitlePart = position
  .extend({
    text: z.string().trim().min(1).max(1000).optional(),
    reset: z.boolean().optional(),
    start: relativeFrame.optional(),
    end: relativeFrame.optional(),
  })
  .refine((p) => (p.start === undefined ? p.end === undefined : p.end > p.start))
const subtitlePatch = z
  .object({
    from: relativeFrame,
    to: relativeFrame,
    parts: z.array(subtitlePart).max(500),
  })
  .strict()
  .refine((p) => p.to > p.from)
export const editSchema = z
  .object({
    ...finishFields,
    captionPosition: position.optional(),
    subtitleEdits: z
      .record(z.string().regex(/^[A-Za-z0-9_-]{1,70}@[1-9]\d{0,4}$/), subtitlePatch)
      .optional(),
    trim: z.boolean().optional(),
    primary: primarySchema.optional(),
    layers: layerList.optional(),
    trackOrder: z
      .array(z.enum(defaultTrackOrder))
      .length(defaultTrackOrder.length)
      .refine((ids) => new Set(ids).size === ids.length, '轨道顺序不能重复')
      .optional(),
    mode: z.enum(['speech', 'manual', 'montage']).optional(),
    pace: z.enum(['gentle', 'balanced', 'tight', 'spoken']).optional(),
    target: z.number().min(1).max(14400).optional(),
    dedupe: z.boolean().optional(),
    scriptCorrections: z.boolean().optional(),
    burn: z.boolean().optional(),
    restore: z.array(z.string().max(80)).max(500).optional(),
    protect: z.array(segment).max(500).optional(),
    cuts: z.array(segment).max(500).optional(),
    musicGain: gain,
    liteScene: z.string().max(200000).optional(),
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
