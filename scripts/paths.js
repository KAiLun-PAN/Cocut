// Convert the MIT Screen Swarm project's 28 motion paths to compact, normalized
// keyframes. Run on a prepared workbench-data.json, never on user footage.
import { readFileSync, writeFileSync } from 'node:fs'
const data = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const rect = {
  timeline: [0, 618, 1920, 398],
  media: [0, 98, 680, 280],
  controls: [0, 378, 680, 240],
  inspector: [1360, 98, 560, 520],
  transport: [680, 500, 680, 118],
}
const paths = data.crew.map(({ area = 'timeline', segments, size }) => {
  const [left, top, w, h] = rect[area]
  const normalize = ([x, y]) => [Math.round((1000 * (x - left)) / w), Math.round((1000 * (y - top)) / h)]
  return [
    area,
    size,
    normalize(segments[0].p0),
    segments.map((s) => [
      Math.round((s.to * 10000) / data.durationInFrames),
      ...normalize(s.p1),
      Math.round(s.bend * 1000),
      s.kind[0],
    ]),
  ]
})
writeFileSync('public/motion.json', JSON.stringify(paths))
