import { createCanvas } from '@napi-rs/canvas'
export * from '../public/painter.js'
export function grain(w, h, dark = true, amount = 7) {
  const surface = createCanvas(w, h),
    ctx = surface.getContext('2d'),
    pixels = ctx.createImageData(w, h)
  let seed = 13579
  for (let i = 0; i < w * h; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const x = (i % w) / w - 0.42,
      y = Math.floor(i / w) / h - 0.4
    const v = (dark ? 28 : 249) - (x * x + y * y) * (dark ? 24 : 16) + (seed / 4294967296 - 0.5) * amount
    pixels.data.set(dark ? [v - 2, v - 1, v + 1, 255] : [v, v - 2, v - 7, 255], 4 * i)
  }
  ctx.putImageData(pixels, 0, 0)
  return surface
}
