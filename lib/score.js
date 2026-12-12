import { writeFile } from 'node:fs/promises'
import { scoreBytes } from '../public/soundtrack.js'
export function score(...args) {
  const pcm = scoreBytes(...args)
  return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)
}
export async function writeScore(path, ...args) {
  await writeFile(path, score(...args))
}
