import { sequence, assemble } from './sequence.js'
import { stage } from './stage.js'
const $ = (s) => document.getElementById(s)
let motion
export function swarm({ video, bin, click, onEnd, steps, show, edit, analysis, img, notify }) {
  const tape = sequence(edit, analysis)
  const sources = new Map()
  for (const layer of tape.layers) {
    const item = bin.getItem(layer.asset, layer.revision)
    if (!item || sources.has(layer.asset + '-' + layer.revision)) continue
    const image = new Image()
    image.src = bin.poster(item)
    sources.set(layer.asset + '-' + layer.revision, {
      image,
      name: item.name,
      wave: item.wave,
      duration: item.duration,
    })
  }
  assemble(tape)
  const canvas = document.createElement('canvas')
  canvas.className = 'swarm'
  const c = canvas.getContext('2d')
  let rects,
    draw,
    frameId,
    disposed = false,
    paused = false,
    offset = 0,
    started = 0,
    progress = 0,
    index = 0
  const scale = 1000,
    duration = Math.max(12, Math.min(edit.duration, 23)) * scale
  const bar = $('playbackRange'),
    toggle = $('hold'),
    meter = $('scrub')
  const getRect = (el) => el.getBoundingClientRect()
  const shelf = $('bank').parentElement
  const initialTop = shelf.scrollTop
  const placed = new Set(['main', ...tape.layers.map((l) => l.asset)])
  // Reserve a small preview for pinned versions or cards that are scrolled
  // out of the visible bin. Never begin a transfer on the Import button.
  function dock(area, i) {
    const width = clampWidth(area.width ? area.width / 2 - 18 : innerWidth / 5)
    return {
      x: (area.width ? area.x + 12 : 10) + (i % 2) * (width + 6),
      y: area.width
        ? Math.max(area.y, area.bottom - width * 0.58 - 10)
        : Math.max(12, rects.ruler.y - width * 0.58 - 43),
      width,
      height: width * 0.56,
    }
  }
  function clampWidth(n) {
    return Math.min(146, Math.max(48, n))
  }
  function resize() {
    const ratio = Math.min(2, devicePixelRatio)
    canvas.width = innerWidth * ratio
    canvas.height = innerHeight * ratio
    c.setTransform(ratio, 0, 0, ratio, 0, 0)
    rects = Object.fromEntries(
      ['ruler', 'samples', 'marks', 'subs', 'shots', 'audio'].map((k) => [k, getRect($(k))])
    )
    rects.crew = [...$('crew').children]
      .map(getRect)
      .filter((el) => el.bottom < rects.ruler.y && el.y >= 40 && el.width > 0)
    rects.transport = getRect(document.querySelector('.transport'))
    const panel = getRect(document.querySelector('.review'))
    if (panel.width && panel.height >= 94 && panel.top >= 0 && panel.bottom <= rects.ruler.y) {
      rects.panel = panel
      rects.inspector = {
        x: panel.left + 22,
        y: panel.top + 54,
        width: Math.max(10, panel.width - 44),
        height: panel.height - 78,
      }
    }
    const visibleShelf = getRect(shelf)
    // On narrow layouts the bin and inspector stack below the timeline.
    // Keep the pickup in view even if a panel has only been scrolled past.
    const area = visibleShelf.top >= 0 && visibleShelf.bottom <= rects.ruler.y ? visibleShelf : { width: 0 }
    rects.assets = {}
    for (const tile of $('bank').querySelectorAll('.assetTile')) {
      const key = tile.parentElement.dataset.asset,
        row = getRect(tile)
      if (!placed.has(key) || !area.width || !row.width || row.top < area.top || row.bottom > area.bottom)
        continue
      rects.assets[key] = {
        rect: row,
        image: tile.querySelector('img'),
        name: tile.parentElement.querySelector('.mediaName').textContent,
      }
    }
    for (const [i, layer] of tape.layers.entries()) {
      const key = layer.asset + '-' + layer.revision
      if (!sources.has(key)) continue
      const rect = bin.getItem(layer.asset)?.revision === layer.revision && rects.assets[layer.asset]?.rect
      rects.assets[key] = { rect: rect || dock(area, i), floating: !rect, ...sources.get(key) }
    }
    rects.bank = [rects.assets.main?.rect || dock(area, 0)]
    rects.floatingMain = !rects.assets.main
    for (const key of ['v2', 'v3', 'a2', 'a3']) rects[key] = getRect($(key))
    if (paused && draw) paint()
  }
  function hide() {
    disposed = true
    cancelAnimationFrame(frameId)
    canvas.remove()
    meter.hidden = true
    for (const el of $('bank').children) el.classList.remove('replaySource')
    bar.oninput = toggle.onclick = null
    document.body.classList.remove(
      'stageReview',
      'showtime',
      'placing',
      'place-v2',
      'place-v3',
      'place-a2',
      'place-a3'
    )
    removeEventListener('resize', resize)
    removeEventListener('scroll', resize, true)
    shelf.scrollTop = initialTop
  }
  function paint() {
    c.clearRect(0, 0, innerWidth, innerHeight)
    const stats = draw(progress, rects, { width: innerWidth, height: innerHeight })
    bar.value = Math.round(progress * scale)
    $('phase').textContent = stats.phase
    $('summary').textContent = stats.active + ' 个光标 · ' + tape.actions.length + ' 条操作'
    while (index < steps.length && steps[index].at <= progress) show(steps[index++].e)
  }
  function tick(now) {
    if (disposed || paused) return
    progress = Math.min(1, Math.max(0, (now - started + offset) / duration))
    paint()
    if (progress < 1) frameId = requestAnimationFrame(tick)
    else onEnd()
  }
  function pause() {
    if (paused) return
    paused = true
    offset = progress * duration
    video.pause()
    toggle.textContent = '继续'
    cancelAnimationFrame(frameId)
  }
  toggle.onclick = () => {
    if (!paused) {
      pause()
      return
    }
    if (progress >= 1) {
      progress = 0
      offset = 0
      index = 0
      video.currentTime = 0
    }
    started = performance.now()
    paused = false
    toggle.textContent = '暂停'
    video.play().catch(() => {})
    frameId = requestAnimationFrame(tick)
  }
  bar.oninput = () => {
    pause()
    progress = Number(bar.value) / scale
    offset = progress * duration
    video.currentTime = Math.max(0, Math.min(edit.duration - 0.035, progress * edit.duration))
    index = steps.findIndex((s) => s.at > progress)
    if (index < 0) index = steps.length
    paint()
  }
  async function prepare() {
    const images = analysis.thumbs.map((t) => {
      const image = new Image()
      image.src = img(t.index)
      return image
    })
    motion ??= await fetch('motion.json').then((r) => r.json())
    await Promise.allSettled(
      [...images, ...[...sources.values()].map((s) => s.image)].map((i) => i.decode())
    )
    if (disposed) return
    draw = stage({
      ctx: c,
      seconds: duration / scale,
      tape,
      analysis,
      motion,
      images,
      click: (f) => {
        if (!paused) click(f)
      },
    })
    document.body.append(canvas)
    document.body.classList.add('showtime')
    for (const el of $('bank').children) if (placed.has(el.dataset.asset)) el.classList.add('replaySource')
    shelf.scrollTop = 0
    if (tape.captions.length || tape.parts.some((p) => p.remove)) document.body.classList.add('stageReview')
    if (tape.layers.length)
      document.body.classList.add('placing', ...tape.layers.map((l) => 'place-' + l.track))
    bar.value = 0
    meter.hidden = false
    toggle.textContent = '暂停'
    resize()
    addEventListener('resize', resize)
    addEventListener('scroll', resize, true)
    started = performance.now()
    frameId = requestAnimationFrame(tick)
    video.play().catch(() => {})
  }
  prepare().catch((e) => {
    if (!disposed) {
      onEnd()
      notify(e.message)
    }
  })
  return hide
}
