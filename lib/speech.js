// Spoken resets are cues, not commands. Only propose a deletion after a
// matching new take. Ambiguous phrases remain untouched. All times are source.
const normal = (s) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\s]/gu, '')
const reset =
  /^(?:重来这(?:一)?句|这(?:一)?句(?:重来|再来|重新来|重新录|再来一遍|从来|出来)|重录这句|重来一遍|重来|再录一遍|retake|takeagain|startagain|onemoretime)$/
const discard = /^(?:这(?:一)?句不要(?:了)?|这句删掉|scratchthat)$/
function prefixScore(attempt, next) {
  if (attempt.length < 2 || attempt.length > 70) return 0
  if (next.startsWith(attempt)) return attempt.length
  // A restarted sentence may have a word or two inserted or transposed.
  if (!next.startsWith(attempt.slice(0, 2))) return 0
  const b = next.slice(0, attempt.length + 3)
  let row = Array(b.length + 1).fill(0)
  for (const ch of attempt) {
    const next = [0]
    for (let j = 0; j < b.length; j++)
      next[j + 1] = ch === b[j] ? row[j] + 1 : Math.max(next[j], row[j + 1])
    row = next
  }
  return row.at(-1) / attempt.length >= 0.63 ? row.at(-1) - 0.5 : 0
}

// Whisper often assigns a long pause to the first word of the following cue.
// Move such an edge inside a measured pause, leaving a small head/tail handle.
export function fitWords(cues, gaps) {
  return cues.map((cue, i) => {
    const first = cue.words?.[0],
      last = cue.words?.at(-1)
    if (!first || !last) return cue
    const head = gaps.find(
      (g) => g.end > first.start + 0.08 && g.start < first.start + 0.12 && g.end <= first.end - 0.025
    )
    const tail = gaps.find(
      (g) => g.start < last.end - 0.08 && g.end > last.end - 0.1 && g.start >= last.start + 0.035
    )
    const start = head ? Math.max(cue.start, head.end - 0.035) : cue.start
    const end = tail ? Math.min(cue.end, tail.start + 0.04) : cue.end
    return end - start > 0.09
      ? { ...cue, start: Math.max(0, +start.toFixed(3)), end: +end.toFixed(3) }
      : cue
  })
}

// A prompt can disambiguate a partial retry like "I'll bring the re... /
// retake / report today". Keep the unique prefix only on a word boundary.
function partial(prev, after, guide, gaps) {
  const words = prev?.words || []
  if (!guide || !after || words.length < 2) return
  for (let j = words.length - 1; j > 0; j--) {
    const prefix = words
      .slice(0, j)
      .map((w) => w.text)
      .join('')
      .trim()
    const tail = words
      .slice(j)
      .map((w) => w.text)
      .join('')
      .trim()
    const anchor = normal(prefix) + after.slice(0, 10)
    if (
      normal(prefix).length < 2 ||
      anchor.length < 7 ||
      !normal(tail).startsWith(after[0]) ||
      !guide.includes(anchor)
    )
      continue
    const p = words[j - 1],
      n = words[j]
    const gap = gaps.find(
      (g) =>
        g.start > p.end - 0.09 &&
        g.start < p.end + 0.17 &&
        g.end < Math.max(n.end + 0.03, n.start + 0.1) &&
        g.end - g.start > 0.1
    )
    if (!gap) continue
    return {
      prefix,
      tail,
      boundary: (gap.start + gap.end) / 2,
      words: words.slice(0, j),
      remaining: words.slice(j),
    }
  }
}
export function retries(input, { script = '', gaps = [], duration = Infinity, emit = () => {} } = {}) {
  const guide = normal(script)
  const cues = input.map((c) => ({ ...c })),
    decisions = [],
    unresolved = []
  let nextId = cues.reduce((n, c) => Math.max(n, c.id), 0) + 1
  for (let i = 1; i < cues.length; i++) {
    const marker = cues[i],
      token = normal(marker.text),
      drop = discard.test(token)
    if (!drop && !reset.test(token)) continue
    const prev = cues[i - 1],
      next = cues[i + 1]
    if (marker.start - prev.end > 3.5 || (!drop && (!next || next.start - marker.end > 4.5))) continue
    const after = normal(
      cues
        .slice(i + 1, i + 5)
        .map((c) => c.text)
        .join('')
    )
    let first = drop ? i - 1 : null,
      best = 0
    if (!drop) {
      let attempt = ''
      for (let j = i - 1; j >= Math.max(0, i - 4); j--) {
        if (
          marker.start - cues[j].start > 12 ||
          reset.test(normal(cues[j].text)) ||
          discard.test(normal(cues[j].text))
        )
          break
        attempt = normal(cues[j].text) + attempt
        const score = prefixScore(attempt, after)
        if (score >= 2 && score > best) {
          first = j
          best = score
        }
      }
    }
    if (first === null) {
      const split = partial(prev, after, guide, gaps)
      if (!split) {
        unresolved.push(marker.id)
        emit('story', 'warn', marker.start, '重录范围不明，保留待审 · ' + marker.text)
        continue
      }
      const boundary = +split.boundary.toFixed(3)
      const suffix = {
        id: nextId++,
        text: split.tail,
        start: boundary,
        end: prev.end,
        words: split.remaining,
      }
      Object.assign(prev, { text: split.prefix, end: boundary, words: split.words })
      cues.splice(i, 0, suffix)
      first = i
      i++
    }
    const a = cues[first],
      prior = cues[first - 1]
    if ((prior && prior.end > a.start + 0.001) || (next && next.start < marker.end - 0.001)) continue
    const start = prior ? Math.min(a.start, prior.end + Math.min(0.17, (a.start - prior.end) * 0.56)) : 0
    const end = Math.min(duration, Math.max(marker.end, (next?.start ?? marker.end + 0.15) - 0.15))
    const removed = cues.slice(first, i + 1).map((c) => c.id)
    const reason = (drop ? '口头弃用' : '重录口令') + ' · ' + a.text + ' … ' + marker.text
    decisions.push({
      type: 'retake',
      start: +start.toFixed(3),
      end: +end.toFixed(3),
      cue: a.id,
      marker: marker.id,
      removed,
      reason,
    })
    emit('story', 'retake', a.start, reason)
  }
  return { cues, decisions, unresolved }
}

// Project a reviewed, one-phrase-per-line script onto the ASR word clock.
// A phrase must have local evidence as well as a high overall alignment.
// Never use invented time spans for a missing section or an unmatched number.
function charClock(cue) {
  const count = (t) => Array.from(t).filter((ch) => normal(ch)).length
  const words = cue.words || [],
    length = count(cue.text)
  const source = words.length && words.reduce((sum, w) => sum + count(w.text), 0) === length ? words : [cue]
  const clock = []
  for (const word of source) {
    const begin = Math.max(cue.start, word.start),
      end = Math.min(cue.end, word.end)
    const n = count(word.text)
    for (let i = 0; i < n; i++) {
      const start = begin + ((end - begin) * i) / n
      clock.push({ start, end: begin + ((end - begin) * (i + 1)) / n })
    }
  }
  if (clock.length) {
    clock[0].start = cue.start
    clock.at(-1).end = cue.end
  }
  return clock
}
function matchLines(a, b, lines, score, cues, excluded) {
  if (score < 0.82) return { reason: '提词稿与录音匹配度不足' }
  if (!lines.length || lines.some((line) => line.length > 140) || lines.length > 9999)
    return { reason: '请按短句分行，每行不超过 140 个字符' }
  const groups = Array.from(lines, () => [])
  for (const ref of b) groups[ref.line].push(ref)
  const rows = [],
    uncertain = []
  let origin = -1
  for (const [i, group] of groups.entries()) {
    const anchors = group.filter((r) => r.link != null)
    const hits = anchors.filter((r) => r.key === a[r.link].key).length
    if (!anchors.length || anchors.length < 0.66 * group.length || hits < 0.43 * group.length)
      return { reason: '第 ' + (i + 1) + ' 行缺少对应语音' }
    const first = anchors[0].link,
      last = anchors.at(-1).link
    if (first - origin > Math.max(4, 0.6 * group.length) || last - first + 1 > group.length * 1.7 + 2)
      return { reason: '第 ' + (i + 1) + ' 行附近存在未对齐的内容' }
    const start = Math.max(rows.at(-1)?.end || 0, +a[first].start.toFixed(3))
    const end = +a[last].end.toFixed(3)
    if (!Number.isFinite(start + end) || end - start < 0.075)
      return { reason: '第 ' + (i + 1) + ' 行时间过短' }
    if (hits < group.length || last - first + 1 !== group.length || first > origin + 1)
      uncertain.push(i + 1)
    origin = last
    rows.push({ id: i + 1, text: lines[i], start, end })
  }
  const digits = (xs) =>
    xs.flatMap((t) => t.normalize('NFKC').match(/[+-]?\d+(?:[.:,]\d+)*%?/gu) || []).join('|')
  if (digits(cues.filter((c) => !excluded.has(c.id)).map((c) => c.text)) !== digits(lines))
    return { reason: '稿件数字与识别结果不同' }
  if (a.length - 1 - origin > 3) return { reason: '结尾有未对齐的语音' }
  const retakes = cues.filter((c) => excluded.has(c.id))
  if (retakes.some((c) => rows.some((r) => r.start < c.end && r.end > c.start)))
    return { reason: '有字幕跨过重录边界' }
  if (retakes.length) {
    const reserved = new Set(retakes.map((c) => c.id))
    let id = 1
    for (const c of rows) {
      while (reserved.has(id)) id++
      c.id = id++
    }
    for (const [k, ordinal] of uncertain.entries()) uncertain[k] = rows[ordinal - 1].id
    rows.push(...retakes)
    rows.sort((a, b) => a.start - b.start)
  }
  return { lines: rows, uncertain }
}
// Align characters to a supplied script after excluding false starts. Only
// small, high-confidence substitutions are eligible for display corrections.
// Score never deletes speech. Keep numbers exactly as transcribed.
export function align(cues, script, decisions = [], scriptCaptions = false) {
  if (!script) return { edits: {}, score: null }
  const excluded = new Set(decisions.flatMap((d) => d.removed || [d.cue]))
  const chosen = cues.filter((c) => !excluded.has(c.id)),
    a = [],
    b = []
  const lines = script
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean)
  for (const cue of chosen) {
    const clock = scriptCaptions ? charClock(cue) : []
    let pos = 0
    for (const [i, ch] of Array.from(cue.text).entries()) {
      const key = normal(ch)
      if (key) a.push({ key, ch, id: cue.id, i, ...clock[pos++] })
    }
  }
  for (const [line, text] of lines.entries())
    for (const ch of text) {
      const key = normal(ch)
      if (key) b.push({ key, ch, line })
    }
  const n = a.length,
    m = b.length
  if (!n || !m) return { edits: {}, score: 0 }
  if ((n + 1) * (m + 1) > 16e6)
    throw Error(
      'Script alignment exceeds 16 million character pairs. Split the programme into shorter chapters.'
    )
  const trace = new Uint8Array((n + 1) * (m + 1))
  let prev = Int32Array.from({ length: m + 1 }, (_, i) => -2 * i),
    cur = new Int32Array(m + 1)
  for (let i = 1; i <= n; i++) {
    cur[0] = -2 * i
    for (let j = 1; j <= m; j++) {
      const match = prev[j - 1] + (a[i - 1].key === b[j - 1].key ? 3 : -1)
      const left = cur[j - 1] - 2,
        up = prev[j] - 2
      const score = Math.max(match, left, up)
      cur[j] = score
      trace[i * (m + 1) + j] = match === score ? 1 : up === score ? 2 : 3
    }
    ;[prev, cur] = [cur, prev]
  }
  let i = n,
    j = m,
    hits = 0
  const map = new Map()
  while (i > 0 && j > 0) {
    const d = trace[i * (m + 1) + j]
    if (d === 1) {
      const item = a[--i],
        ref = b[--j]
      ref.link = i
      if (item.key === ref.key) hits++
      if (!map.has(item.id)) map.set(item.id, [])
      map.get(item.id).push({ item, ref })
    } else if (d === 2) i--
    else j--
  }
  const score = +((2 * hits) / (m + n)).toFixed(4)
  if (scriptCaptions) {
    const match = matchLines(a, b, lines, score, cues, excluded)
    if (match.lines) return { edits: {}, score, ...match }
    return { edits: {}, score, reason: match.reason }
  }
  const edits = {},
    guide = normal(script)
  if (score > 0.76)
    for (const cue of chosen) {
      const row = map.get(cue.id) || [],
        chars = Array.from(cue.text)
      const corrections = row.filter((p) => p.item.key !== p.ref.key)
      if (
        row.length !== normal(cue.text).length ||
        !corrections.length ||
        corrections.length > Math.floor(row.length / 4)
      )
        continue
      if (
        !corrections.every(
          (p) => /^[\p{Script=Han}]$/u.test(p.item.ch) && /^[\p{Script=Han}]$/u.test(p.ref.ch)
        )
      )
        continue
      for (const { item, ref } of corrections) chars[item.i] = ref.ch
      if (!guide.includes(normal(chars.join('')))) continue
      if (
        corrections.some(({ item, ref }) =>
          /[零一二三四五六七八九十百千万亿两不没无]/.test(item.ch + ref.ch)
        )
      )
        continue
      edits[cue.id] = chars.join('')
    }
  return { edits, score }
}
