import { stat } from 'node:fs/promises'
import { encode } from '../lib/media.js'
import { assetFlags } from '../lib/library.js'

// Decode full-bandwidth samples. Folding channels to mono would cancel
// opposite-phase transients. Keep a peak and a power estimate every 5 ms.
const cache = new Map()
const rate = 48000
export async function peaks(path) {
  const info = await stat(path)
  const key = JSON.stringify([path, info.size, info.mtimeMs])
  if (!cache.has(key)) {
    if (cache.size >= 64) cache.delete(cache.keys().next().value)
    cache.set(
      key,
      decode(path).catch((e) => {
        cache.delete(key)
        throw e
      })
    )
  }
  return cache.get(key)
}
async function decode(path) {
  let stride = 240,
    n = 0,
    peak = 0,
    power = 0,
    tail = Buffer.alloc(0)
  const levels = []
  function finish() {
    levels.push(peak, power / n)
    peak = power = n = 0
    // Bound memory for long sources while preserving the strongest transient.
    if (levels.length >= 131072) {
      for (let i = 0; i < levels.length; i += 4) {
        levels[i / 2] = Math.max(levels[i], levels[i + 2])
        levels[i / 2 + 1] = (levels[i + 1] + levels[i + 3]) / 2
      }
      levels.length /= 2
      stride *= 2
    }
  }
  await encode(
    [...assetFlags, '-i', path, '-map', '0:a:0', '-vn', '-ar', rate, '-ac', 2, '-f', 's16le', 'pipe:1'],
    {
      data(chunk) {
        const b = tail.length ? Buffer.concat([tail, chunk]) : chunk
        let i = 0
        for (; i + 4 <= b.length; i += 4) {
          const left = b.readInt16LE(i),
            right = b.readInt16LE(i + 2)
          peak = Math.max(peak, Math.abs(left), Math.abs(right))
          power += (left * left + right * right) / 2
          if (++n === stride) finish()
        }
        tail = b.subarray(i)
      },
    }
  )
  if (n) finish()
  // Square-root companding leaves more precision for quiet speech and tails.
  const data = Buffer.alloc(levels.length)
  for (let i = 0; i < levels.length; i++) {
    const level = i % 2 ? Math.sqrt(levels[i]) : levels[i]
    data[i] = Math.round(255 * Math.sqrt(level / 32768))
  }
  return { hz: rate / stride, packed: data.toString('base64') }
}
