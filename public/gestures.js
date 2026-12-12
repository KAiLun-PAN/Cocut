// Build the screen-space handles once per layout. Geometry and times are
// shared by the object being dragged and its pointer, including after a seek.
const mid = (r, x = 0.5, y = 0.5) => [r.x + x * r.width, r.y + y * r.height]
const rank = (i, n) => (n <= 1 ? 0.4 : i / (n - 1))
export const rippleStart = 0.549,
  rippleEnd = 0.638
// Identical rows in the browser and the headless replay. A transfer starts
// from the same row that contains its caption or receives the rejected take.
export function reviewRows(rect) {
  if (!rect?.width || rect.height < 94) return []
  const count = Math.min(7, Math.max(1, Math.floor((rect.height - 44) / 58)))
  const step = Math.min(68, (rect.height - 44) / count)
  return Array.from({ length: count }, (_, i) => ({
    x: rect.x + 11,
    y: rect.y + 39 + i * step,
    width: rect.width - 22,
    height: step - 5,
  }))
}

export function handles(tape, analysis, rects) {
  const { shots: v, audio: a, subs: s, marks: m, samples: h, ruler: r, bank, crew } = rects
  const { frames: N, output: M, reels, parts, splits, captions } = tape
  const keeps = parts.filter((p) => !p.remove),
    waste = parts.filter((p) => p.remove)
  const dense = keeps.length > 8
  const W = v.width,
    fps = analysis.meta.fps
  const source = (x) => v.x + (W * x) / N,
    dest = (x) => v.x + (W * x) / M
  const jobs = new Map()
  // Lower numbers reserve a pointer first. Every job has a real tape key.
  function add(task, key, start, end, from, to, priority = 1, area = 'timeline', curve = 0) {
    const id = task + ':' + key
    const job = { id, task, key, start, end, a: from, b: to, priority, area, bend: curve }
    jobs.set(id, job)
    return job
  }
  const thumbAt = (p) => bank[Math.min(bank.length - 1, Math.floor(p * bank.length))] || h
  const rows = reviewRows(rects.panel)
  const inspector = (i, n) => {
    if (rows.length) return mid(rows[i % rows.length], 0.28 + (i % 4) * 0.1, 0.65)
    const row = crew.length && crew[i % crew.length]
    if (row?.height && row.y < r.y) return mid(row, 0.35 + (i % 4) * 0.1)
    if (rects.inspector?.height)
      return mid(rects.inspector, 0.35 + (i % 4) * 0.1, 0.12 + (0.76 * (i % 6)) / 5)
    return mid(h, 0.06 + 0.88 * rank(i, n))
  }
  for (const [i, reel] of reels.entries()) {
    const { from, to } = reel
    const card = thumbAt((from + to) / 2 / N)
    const start = 0.026 + rank(i, reels.length) * 0.147 + (i % 3) * 0.002
    const end = start + 0.04 + (i % 4) * 0.003
    const grab = mid(card, 0.22 + (i % 4) * 0.19, 0.31 + (i % 3) * 0.16)
    const job = add(
      '取景',
      i,
      start,
      end,
      grab,
      [source(from + (to - from) * 0.53), v.y + v.height * 0.52],
      0,
      'media',
      0.035 + (i % 4) * 0.015
    )
    job.thumb = card
    if (analysis.audio.wave.length)
      add(
        '波形',
        i,
        start + 0.012,
        end + 0.012,
        [source(from), a.y + a.height / 2],
        [source(to), a.y + a.height / 2],
        2
      )
  }
  const sampled = Math.min(6, analysis.thumbs.length)
  for (let i = 0; i < sampled; i++) {
    const f = rank(i, sampled),
      start = 0.086 + i * 0.026,
      card = thumbAt(f)
    const job = add(
      '抽帧',
      i,
      start,
      start + 0.048,
      mid(card, 0.16 + 0.68 * f, 0.45),
      [source(f * N), h.y + h.height * 0.55],
      2,
      'media',
      0.057
    )
    job.thumb = card
  }
  const upper = analysis.audio.wave.length ? a.y + a.height : v.y + v.height
  for (const [i, { at, id }] of splits.entries()) {
    const x = source(at),
      start = 0.238 + rank(i, splits.length) * 0.154
    add('切分', id, start, start + 0.025, [x, m.y + 1], [x, upper], 0)
    add('定位', id, start - 0.035, start - 0.009, [x, r.y + 4], [x, m.y + 1], 2)
  }
  for (const [i, p] of waste.entries()) {
    const q = rank(i, waste.length),
      x = source(p.from),
      right = source(p.to),
      y = v.y + v.height * 0.5
    const at = 0.373 + q * 0.094,
      drop = 0.425 + q * 0.084
    add('选区', p.id, at, at + 0.023, [x, y], [right, y])
    add(
      '移除',
      p.id,
      drop,
      drop + 0.042,
      [(x + right) / 2, y],
      inspector(i, waste.length),
      0,
      'timeline',
      -0.045
    )
    if (analysis.audio.wave.length)
      add('听检', p.id, at + 0.006, at + 0.028, [x, a.y + a.height * 0.4], [right, a.y + a.height * 0.4], 3)
  }
  for (const [i, p] of keeps.entries()) {
    const { id, from, to, at } = p,
      q = rank(i, keeps.length)
    const left = dest(at),
      right = dest(at + to - from),
      w = right - left
    const start = 0.391 + q * 0.098
    add('留段', id, start, start + 0.03, [source(from), m.y + 6], [source(to), m.y + 6], 2)
    for (const [j, row] of [v, ...(analysis.audio.wave.length ? [a] : [])].entries()) {
      const k = j ? 0.68 : 0.38,
        y = row.y + row.height * k
      if (!j || !dense)
        add(
          j ? '声轨' : '吸附',
          id,
          rippleStart,
          rippleEnd,
          [source(from + (to - from) * k), y],
          [left + w * k, y],
          j ? 2 : 1
        )
      const scan = 0.866 + q * 0.068 + j * 0.022
      add(j ? '检查' : '预览', id, scan, scan + 0.029, [left, y], [Math.max(left, right - 1), y], 3)
    }
    if (p.fade && analysis.audio.wave.length) {
      const action = tape.actions[p.fade - 1]
      for (let d = 0; d < 2; d++) {
        const start = 0.647 + q * 0.117 + d * 0.017
        const ms = Math.round(((d ? action.outSamples : action.inSamples) * 1000) / action.rate)
        const x = d ? Math.max(left, right - 2) : left
        const x1 = x + (d ? -1 : 1) * Math.min(w * 0.45, Math.max(4, (ms * fps * W) / (1000 * M)))
        const job = add(
          d ? '淡出' : '淡入',
          p.fade,
          start,
          start + 0.021,
          [x, a.y + a.height - 3],
          [x1, a.y + 4],
          dense ? 2 : 1
        )
        job.ms = ms
      }
    }
  }
  // A large ripple occupies many hands at once. Give them time to reach
  // the inspector before picking up the first subtitle on a dense edit.
  const cueStart = dense ? rippleEnd + 0.025 : 0.588
  for (const [i, cue] of captions.entries()) {
    const start = cueStart + rank(i, captions.length) * (dense ? 0.24 : 0.26),
      end = start + Math.min(0.051, 1.26 / captions.length)
    const x = dest(cue.start * fps),
      w = Math.max(1, dest(cue.end * fps) - x - 1.5)
    const y = s.y + s.height * 0.7
    add(
      '字幕',
      cue.seq,
      start,
      end,
      inspector(i, captions.length),
      [x + w * 0.35, s.y + s.height * 0.5],
      1,
      'inspector',
      0.04
    )
    add('对齐', cue.seq, end + 0.011, end + 0.024, [x, y], [x + w, y], 3)
  }
  for (const [op, lane, task] of [
    ['graphic', s, '动效'],
    ['reframe', v, '近景'],
  ]) {
    if (!lane || lane.height < 5) continue
    const list = tape.actions.filter((item) => item.op === op)
    for (const [i, { id, scene, shot }] of list.entries()) {
      const y = lane.y + lane.height - 3
      const start = (scene ? 0.715 : 0.751) + rank(i, list.length) * 0.181
      const left = dest(scene ? scene.start * fps : shot.at)
      const right = dest(scene ? scene.end * fps : shot.at + shot.frames)
      add(task, id, start, start + Math.min(0.036, 0.41 / list.length), [left, y], [right, y], 2)
    }
  }
  for (const clip of tape.layers || []) {
    const lane = rects[clip.track],
      item = rects.assets?.[clip.asset + '-' + clip.revision] || rects.assets?.[clip.asset]
    if (!lane?.width || !item) continue
    const start = 0.572 + (clip.at / M) * 0.203 + (clip.track.startsWith('a') ? 0.014 : 0)
    const x = dest(clip.at),
      w = Math.max(2, dest(clip.at + clip.frames) - x - 1)
    const task = { v2: '叠加', v3: '画中画', a2: '配乐', a3: '音效' }[clip.track]
    const job = add(
      task,
      clip.seq,
      start,
      start + Math.min(0.059, 0.95 / tape.layers.length),
      mid(item.rect, 0.42),
      [x + w * 0.42, lane.y + lane.height * 0.5],
      0,
      'media',
      0.065
    )
    job.item = item
  }
  add('验收', 0, 0.897, 0.982, [v.x, r.y + 9], [v.x + W, r.y + 9], 0, 'transport')
  return jobs
}
