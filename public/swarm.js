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
  function resize() {
    const ratio = Math.min(2, devicePixelRatio)
    canvas.width = innerWidth * ratio
    canvas.height = innerHeight * ratio
    c.setTransform(ratio, 0, 0, ratio, 0, 0)
    rects = Object.fromEntries(
      ['ruler', 'samples', 'marks', 'subs', 'shots', 'audio'].map((k) => [k, getRect($(k))])
    )
    for (const k of ['bank', 'crew']) {
      const children = [...$(k).children]
        .map(getRect)
        .filter((el) => el.y + el.height < rects.ruler.y && el.y >= 40 && el.width > 0)
      rects[k] = children.length ? children : [rects.samples]
    }
    const area = $('bank').parentElement.getBoundingClientRect()
    rects.assets = {}
    for (const tile of $('bank').querySelectorAll('.assetTile')) {
      const key = tile.parentElement.dataset.asset,
        row = getRect(tile)
      rects.assets[key] = {
        rect: row.top >= area.top && row.bottom <= area.bottom ? row : getRect($('addMedia')),
        image: tile.querySelector('img'),
        name: tile.parentElement.querySelector('.mediaName').textContent,
      }
    }
    for (const layer of tape.layers) {
      const key = layer.asset + '-' + layer.revision
      if (sources.has(key))
        rects.assets[key] = { rect: rects.assets[layer.asset]?.rect || rects.samples, ...sources.get(key) }
    }
    if (rects.assets.main) rects.bank = [rects.assets.main.rect]
    for (const key of ['v2', 'v3', 'a2', 'a3']) rects[key] = getRect($(key))
    if (paused && draw) paint()
  }
  function hide() {
    disposed = true
    cancelAnimationFrame(frameId)
    canvas.remove()
    meter.hidden = true
    bar.oninput = toggle.onclick = null
    document.body.classList.remove('showtime', 'placing', 'place-v2', 'place-v3', 'place-a2', 'place-a3')
    removeEventListener('resize', resize)
    removeEventListener('scroll', resize, true)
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
      tape,
      analysis,
      edit,
      motion,
      images,
      click: (f) => {
        if (!paused) click(f)
      },
    })
    document.body.append(canvas)
    document.body.classList.add('showtime')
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
