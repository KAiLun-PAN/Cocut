// Re-time recorded operations for legibility. No invented jobs, timers never edit media.
export const roles = {
  vision: ['镜头', '#76baff', 'shots'],
  sound: ['音频', '#56e0ba', 'audio'],
  story: ['叙事', '#ff8aae', 'marks'],
  captions: ['字幕', '#c4a2ff', 'subs'],
  graphics: ['动效', '#ffd77e', 'subs'],
  picture: ['配图', '#ffad75', 'shots'],
  music: ['配乐', '#79dbf2', 'audio'],
  master: ['主剪', '#8ccffc', 'shots'],
}
const $ = (s) => document.getElementById(s)
export function schedule(events) {
  const tasks = []
  const latest = events.findLast((e) => e.action === 'verified')?.seq ?? Infinity
  const prev = events.findLast((e) => e.action === 'verified' && e.seq < latest)?.seq || 0
  const phases = [
    [100, 3900, (e) => ['sample', 'quiet', 'cue', 'retake', 'select'].includes(e.action)],
    [4100, 2500, (e) => e.seq > prev && ['cut', 'skip', 'proposal', 'model'].includes(e.action)],
    [
      6700,
      3100,
      (e) => e.seq > prev && ['splice', 'place', 'asset', 'scene', 'bed', 'reframe'].includes(e.action),
    ],
    [10000, 1300, (e) => e.seq > prev && ['render', 'verified'].includes(e.action)],
  ]
  phases.forEach(([base, span, test], phase) => {
    Object.keys(roles).forEach((role, i) => {
      const items = events.filter((e) => e.role === role && test(e))
      const limit = Math.min(items.length, Math.ceil(span / 310))
      for (let j = 0; j < limit; j++) {
        const index = limit === 1 ? items.length - 1 : Math.round((j * (items.length - 1)) / (limit - 1))
        tasks.push({ at: base + 45 * i + (span * j) / limit, e: items[index], phase })
      }
    })
  })
  return tasks.sort((a, b) => a.at - b.at)
}
let ctx,
  fx = true,
  lastSound = 0
$('fx').onclick = () => {
  fx = !fx
  if (fx) {
    ctx ??= new AudioContext()
    ctx.resume()
    beep(820)
  }
  $('fx')
    .querySelector('use')
    .setAttribute('href', fx ? '#sound' : '#mute')
  $('fx').setAttribute('aria-pressed', fx)
}
export function unlock() {
  if (fx) {
    ctx ??= new AudioContext()
    ctx.resume()
  }
}
export function beep(freq) {
  if (!fx || !ctx || performance.now() - lastSound < 48) return
  lastSound = performance.now()
  const osc = ctx.createOscillator(),
    g = ctx.createGain(),
    t = ctx.currentTime
  osc.frequency.setValueAtTime(freq, t)
  osc.frequency.exponentialRampToValueAtTime(freq * 0.72, t + 0.055)
  g.gain.setValueAtTime(0.0001, t)
  g.gain.exponentialRampToValueAtTime(0.028, t + 0.004)
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.08)
  osc.connect(g).connect(ctx.destination)
  osc.start()
  osc.stop(t + 0.09)
}
const pointers = new Map()
export function clear() {
  for (const p of pointers.values()) {
    clearTimeout(p.lift)
    clearTimeout(p.pulse)
  }
  pointers.clear()
  $('pointers').replaceChildren()
}
export function point(e, duration) {
  const role = e.role
  if (!roles[role] || !duration) return
  const [name, color, track] = roles[role]
  const lane = $(track).getBoundingClientRect(),
    rail = $('rail').getBoundingClientRect()
  const ratio = Math.max(0.005, Math.min(0.99, e.time / duration))
  let x = lane.left + ratio * lane.width,
    y = lane.top + lane.height * 0.48
  if (role === 'vision' && e.action === 'sample' && window.innerWidth > 820) {
    const thumbs = [...$('bank').children],
      t = thumbs[Math.min(thumbs.length - 1, Math.floor(ratio * thumbs.length))]
    if (t) {
      const box = t.getBoundingClientRect()
      if (box.bottom < rail.top - 20 && box.top > 85) {
        x = box.left + box.width * 0.58
        y = box.top + box.height * 0.54
      }
    }
  }
  if (e.action === 'cue') y = $('subs').getBoundingClientRect().top + 4
  if (e.action === 'render' || e.action === 'verified') y = $('ruler').getBoundingClientRect().top + 9
  if ((x < rail.left && role !== 'vision') || x > rail.right || y > innerHeight || y < 0) return
  let p = pointers.get(role)
  if (!p) {
    const el = document.createElement('div')
    el.className = 'pointer'
    el.style.setProperty('--tone', color)
    el.innerHTML = '<svg><use href="#cursor"/></svg><b></b>'
    el.querySelector('b').textContent = name
    const from = $('crew')
      .querySelector('[data-role="' + role + '"]')
      ?.getBoundingClientRect()
    el.style.transform = 'translate(' + (from?.left || x) + 'px,' + (from?.top || y) + 'px)'
    $('pointers').append(el)
    el.getBoundingClientRect()
    p = { el, x: from?.left || x, y: from?.top || y }
    pointers.set(role, p)
  }
  clearTimeout(p.lift)
  clearTimeout(p.pulse)
  p.el.classList.remove('pressed')
  const travel = Math.min(252, 84 + Math.hypot(x - p.x, y - p.y) * 0.38)
  p.el.style.setProperty('--travel', travel + 'ms')
  p.x = x
  p.y = y
  const flip =
    x > innerWidth - 95 ||
    y > innerHeight - 55 ||
    (role === 'story' && x > 100) ||
    (role === 'captions' && x > 100)
  p.el.classList.toggle('flip', flip)
  p.el.style.transform = 'translate(' + x + 'px,' + y + 'px)'
  p.pulse = setTimeout(() => {
    p.el.classList.add('pressed')
    p.lift = setTimeout(() => p.el.classList.remove('pressed'), 76)
    const el = document.createElement('i')
    el.className = 'ring'
    el.style.setProperty('--tone', color)
    el.style.left = x - 4 + 'px'
    el.style.top = y - 4 + 'px'
    $('pointers').append(el)
    setTimeout(() => el.remove(), 530)
    beep([935, 650, 1175, 1397, 996, 820, 784, 1047][Object.keys(roles).indexOf(role)])
  }, travel)
}
