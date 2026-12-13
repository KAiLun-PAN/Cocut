import { markPath } from './mark.js'
import { storyboard } from './storyboard.js'
import { captionsFor, combineDraft, editCaption } from './changes.js'
import { composer } from './composer.js'
import { installMarquee } from './marquee.js'
import { installContext } from './context.js'
import { clock, referenceKey, cueReference, visibleFrame } from './references.js'
import { assetBin } from './library.js'
import { timeline } from './timeline.js'
import { monitor } from './monitor.js'
import { swarm } from './swarm.js'
import { roles, schedule, clear, point, unlock, beep } from './replay.js'
const $ = (s) => document.getElementById(s),
  video = $('movie')
$('cocutMark').setAttribute('d', markPath)
let state = {},
  opt = {},
  view = 'cut',
  draft,
  events = [],
  timer,
  dirty = false,
  incoming = false,
  submitted,
  replaying = false,
  progress = 0,
  refreshId = 0,
  toastTimer,
  clientId
const q = (path, id = state.id) =>
  path + '?id=' + encodeURIComponent(id || '') + '&v=' + (state.version || 0)
const add = (box, tag, cls, text) => {
  const el = document.createElement(tag)
  el.className = cls
  if (text != null) el.textContent = text
  box.append(el)
  return el
}
const compact = (t) => clock(t).split('.')[0]
const output = () =>
  !showPublished && (dirty || state.pending?.length) && draft ? draft : state.edit || draft
const current = () => (view === 'source' ? state.analysis?.meta.duration : output()?.duration)
const variant = () => (view === 'source' ? state.analysis?.cues : output()?.captions)
const img = (i) => q('thumb-' + String(i + 1).padStart(3, '0') + '.jpg')
function toast(message) {
  clearTimeout(toastTimer)
  $('toast').textContent = message
  $('toast').hidden = false
  toastTimer = setTimeout(() => ($('toast').hidden = true), 5600)
}
async function api(route, payload, id) {
  if (payload && ['preview', 'render', 'restore'].includes(route))
    payload = { ...payload, revision: payload.revision ?? state.revision ?? 0 }
  const init =
    payload || route === 'selection'
      ? { method: 'POST', headers: { 'X-Cocut': '1' }, body: JSON.stringify(payload) }
      : {}
  if (
    document.body.classList.contains('embedded') &&
    (route.startsWith('desktop-') || route === 'references' || route === 'state')
  ) {
    init.headers ??= {}
    init.headers['X-Cocut-Frame'] = location.pathname.split('/').at(-1)
  }
  const r = await fetch(q(route, id), init),
    data = await r.json()
  if (!r.ok) throw Object.assign(Error(data.error || '操作失败'), { status: r.status })
  return data
}
function menu(open) {
  $('projectMenu').hidden = !open
  $('brand').setAttribute('aria-expanded', open)
}
$('brand').onclick = () => menu($('projectMenu').hidden)
document.addEventListener('click', (e) => {
  if (!e.target.closest('#brand,#projectMenu select')) menu(false)
})
$('project').onclick = $('showInfo').onclick = () => $('info').showModal()
$('openPrefs').onclick = $('adjust').onclick = () => $('settings').showModal()
$('captionsBtn').onclick = () => tab('script')
function panel(active) {
  document.body.classList.toggle('properties', active)
  $('panelToggle').setAttribute('aria-pressed', active)
}
$('hidePanel').onclick = () => panel(false)
$('panelToggle').onclick = () => {
  if (document.body.classList.contains('properties')) panel(false)
  else tab(state.selection ? 'inspector' : 'activity')
}
$('libraryToggle').onclick = () => {
  const hidden = document.body.classList.toggle('noBin')
  $('libraryToggle').setAttribute('aria-pressed', !hidden)
}
$('lanes').onclick = () => {
  const show = document.body.classList.toggle('allTracks')
  $('lanes').setAttribute('aria-pressed', show)
  draw()
}
document.addEventListener('keydown', (e) => {
  if (e.code === 'Escape') {
    menu(false)
    if (
      !e.target.closest('textarea,input,select,dialog,#selectionList') &&
      !bin.isOpen() &&
      !state.selection
    )
      panel(false)
  }
})
function tab(id) {
  panel(true)
  for (const button of document.querySelectorAll('[data-tab]')) {
    const on = button.dataset.tab === id
    button.classList.toggle('on', on)
    $(button.dataset.tab).hidden = !on
  }
}
document.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => tab(b.dataset.tab)))
function crew() {
  $('crew').replaceChildren()
  for (const [id, [name, tone]] of Object.entries(roles)) {
    const row = add($('crew'), 'div', 'member')
    row.dataset.role = id
    row.style.setProperty('--tone', tone)
    row.innerHTML = '<svg><use href="#cursor"/></svg>' + name + '<span>等待中</span>'
  }
}
function note(e, live = false) {
  if (!roles[e.role]) return
  const member = $('crew').querySelector('[data-role="' + e.role + '"]')
  member.classList.toggle('busy', live && e.action !== 'finish' && e.action !== 'verified')
  member.querySelector('span').textContent = e.label
  const el = add($('log'), 'div', 'event')
  if (e.layer?.id) el.dataset.ref = 'clip/' + e.layer.id
  if (e.layer?.id) member.dataset.ref = el.dataset.ref
  else delete member.dataset.ref
  el.style.setProperty('--tone', roles[e.role][1])
  el.title = e.label
  add(el, 'span', '', e.label)
  add(el, 'time', '', clock(e.time))
  $('log').prepend(el)
  if ($('log').children.length > 45) $('log').lastChild.remove()
  $('count').textContent = '#' + String(e.seq).padStart(3, '0')
  if (live)
    point(
      e,
      ['place', 'render', 'verified'].includes(e.action)
        ? state.edit?.duration || state.draft?.duration || current()
        : state.analysis?.meta.duration || events[0]?.meta?.duration
    )
}
function summary() {
  const a = state.analysis,
    e = state.edit
  if (!a) return
  const messages = {
    vision: a.thumbs.length + ' 帧采样',
    sound: a.meta.audio ? a.audio.quiet.length + ' 处静音' : '无音轨',
    story: a.retakes.length + ' 处重录候选',
    captions: (e?.captions.length ?? a.cues.length) + ' 句字幕',
    picture: (e?.layers || []).filter((l) => l.track[0] === 'v').length + ' 处叠加',
    graphics: (e?.storyboard?.scenes.length || 0) + ' 处动效',
    music:
      e?.storyboard && (e.storyboard.music !== 'off' || e.storyboard.sounds.length)
        ? (e.storyboard.music === 'off' ? '' : '配乐 · ') + e.storyboard.sounds.length + ' 处音效'
        : (e?.layers || []).filter((l) => l.track[0] === 'a').length + ' 段配音轨',
    master: e ? e.spans.length + ' 段 · 已校验' : '等待确认',
  }
  for (const m of $('crew').children) {
    m.classList.remove('busy')
    delete m.dataset.ref
    m.querySelector('span').textContent = messages[m.dataset.role]
  }
  $('summary').textContent = e
    ? e.spans.length +
      ' 段  ·  ' +
      e.frames +
      ' 帧  ·  缩短 ' +
      (a.meta.duration - e.duration).toFixed(2) +
      ' 秒'
    : '待合并'
}
const bin = assetBin({
  get: () => state,
  api,
  q,
  seek,
  clock,
  toast,
  stop,
  onDrag: (button, item) => editor.dragMaterial(button, item),
  onSelect: (item) => editor.chooseAsset(item),
  onSelection: (ref, event) => chat.select(ref, event),
  onAdd: (item) => editor.add(item),
  update: (item) => editor.updated(item),
})
const readContext = () => ({
  state,
  draft,
  dirty,
  frame: visibleFrame(
    viewer.time(),
    state.analysis?.meta.fps || 30,
    view === 'cut' ? output()?.frames : state.analysis?.meta.frames
  ),
})
const client = crypto.randomUUID()
const chat = composer({
  client,
  read: readContext,
  focusRegion: (refs) => editor.focusRegion(refs),
  clearFocus: () => editor.select(null, false, { keepReferences: true }),
  onReferences(keys) {
    const selectedCues = new Set(
      keys
        .filter((k) => k.startsWith('caption/') || k.startsWith('source-caption/'))
        .map((k) => k.split('/')[1].split('-')[0])
    )
    editor.references(keys)
    bin.references(keys)
    for (const row of document.querySelectorAll('#changes [data-ref]'))
      row.classList.toggle('referenced', keys.includes(row.dataset.ref))
    for (const row of document.querySelectorAll('#textList [data-cue]'))
      row.classList.toggle('referenced', selectedCues.has(row.dataset.cue))
  },
  bin,
  api,
  toast,
  reveal(ref) {
    if (ref.original) {
      tab('script')
      return seek('source', ref.at / state.analysis.meta.fps)
    }
    if (ref.decision) {
      tab('decisions')
      return seek('source', ref.from / state.analysis.meta.fps)
    }
    if (ref.track) {
      const fps = state.analysis.meta.fps
      const cue =
        ref.cue == null
          ? null
          : draft?.captions.find(
              (c) => c.id === ref.cue && referenceKey(cueReference(c, fps)) === referenceKey(ref)
            )
      return seek('cut', cue?.start ?? ref.at / fps)
    }
    const item = bin.getItem(ref.asset, ref.mediaRevision)
    if (item?.revision) bin.view(item)
    else toast('这份素材还在准备中')
  },
})
const viewer = monitor(video, bin)
const editor = timeline({
  get: () => state,
  options: () => opt,
  draft: () => draft,
  cursor: () => viewer.time(),
  api,
  isCut: () => view === 'cut',
  canStepProposal: () => !dirty && !incoming && !saving,
  mark: (newOpts, data, t, type) => {
    opt = newOpts
    draft = data
    if (JSON.stringify(opt) === JSON.stringify(state.options) && state.edit && !incoming) {
      dirty = false
      document.body.classList.remove('draft')
      $('swarm').disabled = $('replay').disabled = false
      $('apply').disabled = !state.pending?.length
      if (state.pending?.length) $('apply').textContent = '应用协作提案'
    } else markDirty()
    chat.refresh()
    prefs()
    decisions()
    captions()
    display('cut', t, type === 'sync')
    if (dirty) $('summary').textContent = '草稿 · ' + draft.duration.toFixed(2) + ' 秒'
    else summary()
  },
  tab,
  toast,
  stop,
  bin,
  block,
  clock,
  seek,
})
installMarquee({
  read: () => ({
    ...readContext(),
    view,
    asset: bin.active(),
    time: viewer.time(),
    output: output(),
    blocked:
      incoming ||
      saving ||
      showPublished ||
      replaying ||
      hideSwarm ||
      !['ready', 'review'].includes(state.status) ||
      !!document.querySelector('dialog[open]'),
  }),
  chat,
  toast,
  tapTrack(x) {
    if (!current()) return
    stop()
    bin.hide()
    const box = $('tracks').getBoundingClientRect()
    viewer.seek(Math.max(0, Math.min(1, (x - box.left) / box.width)) * current())
    sync()
  },
})
function populate() {
  chat.refresh()
  const a = state.analysis
  bin.draw()
  if (!a) return
  $('sourceInfo').textContent = clock(a.meta.duration) + '  /  ' + a.meta.width + '×' + a.meta.height
  $('spec').textContent = a.meta.height + 'p  ·  ' + Number(a.meta.fps.toFixed(2)) + ' fps'
  $('compare').textContent = state.edit
    ? a.meta.duration.toFixed(1) + 's → ' + state.edit.duration.toFixed(1) + 's'
    : ''
}
function block(track, cls, start, length, total, text) {
  const item = add($(track), 'div', 'block ' + cls, text)
  item.style.left = (100 * start) / total + '%'
  item.style.width = (100 * length) / total + '%'
  return item
}
function draw() {
  const a = state.analysis,
    e = view === 'source' ? draft : output(),
    d = current()
  for (const id of ['ruler', 'marks', 'subs', 'shots']) $(id).replaceChildren()
  document.body.classList.toggle('editView', view === 'cut' && !!e)
  editor.rows(e)
  const canvas = $('audio').querySelector('canvas'),
    ctx = canvas.getContext('2d')
  canvas.width = Math.max(1, $('tracks').clientWidth * 2)
  canvas.height = Math.max(1, $('audio').clientHeight * 2)
  $('samples').replaceChildren()
  if (!a || !d) return
  const mappings = view === 'source' ? [{ start: 0, end: d, output: 0 }] : e.spans
  for (const t of a.thumbs) {
    const span = mappings.find((s) => s.start <= t.time && t.time < s.end)
    if (!span) continue
    const el = add($('samples'), 'i', '')
    el.style.left = ((span.output + t.time - span.start) / d) * 100 + '%'
    el.style.height = Math.min(100, 20 + t.contrast * 0.65 + t.change) + '%'
    el.title = clock(t.time) + ' · 亮度 ' + t.light + ' · 对比度 ' + t.contrast
  }
  const secondsPerTick = d / Math.max(2, Math.floor($('tracks').clientWidth / 85))
  const tick =
    [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 2400, 3600, 7200].find(
      (t) => t >= secondsPerTick
    ) || 7200
  const ticks = d / tick
  for (let i = 0; i < ticks; i++)
    add($('ruler'), 'span', '', d < ticks ? clock((d * i) / ticks) : compact((d * i) / ticks)).style.left =
      (i * 100) / ticks + '%'
  const source = view === 'source',
    spans = source ? [{ start: 0, output: 0, duration: d }] : e.spans
  if (source) {
    for (const r of e?.proposals || []) {
      if (r.blocked) continue
      const mark = block('marks', 'mark remove', r.start, r.end - r.start, d, '删')
      mark.title = r.reason
      mark.dataset.ref = r.type === 'trim' ? 'asset/main' : 'decision/' + r.id
    }
  } else
    spans.forEach((s, i) => {
      const shot = a.reel?.shots.find((t) => s.from >= t.pos && s.to <= t.pos + t.count)
      const start = shot ? (s.from - shot.pos + shot.first) / a.meta.fps : s.start
      const mark = block('marks', 'mark', s.output, s.duration, d, shot ? shot.name : '↳ ' + clock(s.start))
      mark.dataset.ref = 'clip/' + (s.id || 's' + i)
      mark.title = (shot?.name || '原片') + '  ' + clock(start) + ' – ' + clock(start + s.duration)
    })
  for (const c of variant() || []) block('subs', 'sub', c.start, c.end - c.start, d, c.text).title = c.text
  if (!variant()?.length) add($('subs'), 'span', 'silent', '无字幕')
  for (const [i, s] of spans.entries()) {
    const shot = block('shots', 'shot', s.output, s.duration, d)
    const count = Math.max(1, Math.ceil(((s.duration / d) * $('tracks').clientWidth) / 100))
    for (let j = 0; j < count; j++) {
      const index = Math.min(
        a.thumbs.length - 1,
        Math.floor(((s.start + (s.duration * (j + 0.5)) / count) / a.meta.duration) * a.thumbs.length)
      )
      add(shot, 'img', '').src = img(index)
    }

    const W = canvas.width,
      H = canvas.height,
      x = (s.output / d) * W,
      w = (s.duration / d) * W
    ctx.fillStyle = '#203850'
    ctx.fillRect(x, 0, w - 3, H)
    ctx.fillStyle = '#75a5d1'
    for (let j = 0; j < w - 3; j += 5) {
      const idx = Math.floor(((s.start + (s.duration * j) / w) / a.meta.duration) * a.audio.wave.length)
      const height = Math.max(2, Math.min(H, ((a.audio.wave[idx] || 0) * (s.gain ?? 1) * H) / 105))
      ctx.fillRect(x + j, (H - height) / 2, 3, height)
    }
  }
  editor.draw(e)
  sync()
}
function sync() {
  const t = viewer.time(),
    d = current() || 0
  $('now').textContent = clock(t)
  $('total').textContent = ' / ' + clock(d)
  $('needle').style.left = Math.min(99.98, (t / (d || 1)) * 100) + '%'
  const cue = variant()?.find((c) => c.start <= t && t < c.end)
  $('caption').textContent =
    (view === 'source' ||
      (!['studio', 'captions'].includes(output()?.storyboard?.style) &&
        (viewer.active() || !state.published?.burn))) &&
    cue
      ? cue.text
      : ''
}
function display(mode, time = 0, keepPreview = false) {
  if (!keepPreview) bin.hide()
  view = mode === 'cut' && output() ? 'cut' : 'source'
  const virtual =
    view === 'cut' &&
    (!state.edit || dirty || state.pending?.length) &&
    !replaying &&
    !hideSwarm &&
    !showPublished
  viewer.start(virtual ? output() : null, state.analysis?.meta, sync)
  $('source').classList.toggle('on', view === 'source')
  $('cutView').classList.toggle('on', view === 'cut')
  const src = q(view === 'source' || virtual ? 'source' : 'cut.mp4')
  if (video.getAttribute('src') !== src) {
    video.src = src
    video.load()
  }
  viewer.seek(Math.max(0, Math.min(time, (current() || 0.1) - 0.01)))
  draw()
}
function seek(mode, time) {
  stop()
  display(mode, time)
}
function swap(mode) {
  bin.hide()
  if (mode === view) return
  const t = viewer.time(),
    s = output()?.spans.findLast((x) => (mode === 'source' ? x.output : x.start) <= t)
  seek(
    mode,
    s ? (mode === 'source' ? s.start + t - s.output : s.output + Math.min(t - s.start, s.duration)) : 0
  )
}
$('source').onclick = () => swap('source')
$('cutView').onclick = () => swap('cut')
function toggle() {
  if (bin.isOpen()) {
    const media = $('assetBody').querySelector('video,audio')
    if (media) media.paused ? media.play().catch(() => {}) : media.pause()
    else bin.hide()
    return
  }
  if (hideSwarm && !$('scrub').hidden) {
    $('hold').click()
    return
  }
  stop()
  if (video.paused) video.play().catch(() => toast('浏览器无法预览该编码，请播放导出的 MP4'))
  else video.pause()
}
$('toggle').onclick = video.onclick = toggle
function icon(id, name) {
  $(id)
    .querySelector('use')
    .setAttribute('href', '#' + name)
}
video.onplay = () => icon('toggle', 'pause')
video.onpause = () => icon('toggle', 'play')
video.ontimeupdate = sync
video.onseeked = sync
video.onerror = () => {
  if (view === 'source') toast('浏览器不支持原片编码，可在导出后预览成片。')
}
$('volume').onclick = () => {
  video.muted = !video.muted
  icon('volume', video.muted ? 'mute' : 'sound')
}
$('fullscreen').onclick = () =>
  document.fullscreenElement ? document.exitFullscreen() : $('screen').requestFullscreen()
function skip(forward) {
  const list = (output()?.spans || []).map((s) => (view === 'source' ? s.start : s.output))
  seek(
    view,
    forward
      ? (list.find((x) => x > viewer.time() + 0.05) ?? current())
      : (list.findLast((x) => x < viewer.time() - 0.25) ?? 0)
  )
}
$('previous').onclick = () => skip(false)
$('next').onclick = () => skip(true)
document.onkeydown = (e) => {
  if (e.target.closest('input,select,textarea,button,dialog') || document.querySelector('dialog[open]'))
    return
  if (e.code === 'Space') {
    e.preventDefault()
    toggle()
  }
  if (['ArrowLeft', 'ArrowRight'].includes(e.code))
    seek(view, viewer.time() + (e.code === 'ArrowLeft' ? -1 : 1) / (state.analysis?.meta.fps || 30))
}
$('zoom').oninput = () => {
  $('tracks').style.width = Number($('zoom').value) * 100 + '%'
  draw()
}
$('tracks').onpointerdown = (e) => {
  stop()
  bin.hide()
  const box = $('tracks').getBoundingClientRect()
  $('tracks').setPointerCapture(e.pointerId)
  const scrub = (ev) => {
    if (current()) viewer.seek(Math.max(0, Math.min(1, (ev.clientX - box.left) / box.width)) * current())
    sync()
  }
  scrub(e)
  $('tracks').onpointermove = scrub
}
$('tracks').onlostpointercapture = () => ($('tracks').onpointermove = null)
new ResizeObserver(() => draw()).observe($('rail'))
function prefs() {
  for (const k of ['mode', 'pace', 'target'])
    $(k).value = opt[k] ?? { mode: 'speech', pace: 'balanced', target: 15 }[k]
  for (const k of ['dedupe', 'burn']) $(k).checked = !!opt[k]
  $('duration').hidden = opt.mode !== 'montage'
  $('pacing').hidden = ['manual', 'montage'].includes(opt.mode)
  $('scriptFixLabel').hidden = !state.analysis?.guidance?.score || !!state.analysis.guidance.scriptCaptions
  $('edgeLabel').hidden = $('pacing').hidden || !state.analysis?.cues.length
  $('trim').checked = !!opt.trim
  $('trim').disabled = !!opt.primary
  const look = opt.style ?? (opt.art?.length ? 'studio' : 'plain')
  $('look').value = look
  $('music').value = opt.music ?? ''
  $('voice').value = opt.voice ?? ''
  $('burnLabel').hidden = look !== 'plain'
  $('fxLabel').hidden = look !== 'studio'
  $('cameraRow').hidden = look !== 'studio'
  $('camera').value = opt.camera || 'auto'
  $('sfx').checked = opt.sfx !== false
  $('scriptCorrections').checked = opt.scriptCorrections !== false
  $('mode').disabled =
    $('pace').disabled =
    $('target').disabled =
      !!opt.primary || state.status === 'working'
  $('dedupe').disabled = !!opt.primary || $('pacing').hidden || !state.analysis?.retakes.length
  $('burn').disabled = !state.analysis?.cues.length
}
function decisions() {
  const changes = $('changes')
  changes.replaceChildren()
  if (state.analysis?.unresolved?.length)
    add(
      changes,
      'p',
      '',
      state.analysis.unresolved.length + ' 处口令没有足够信息，保留原声，建议核对字幕。'
    )
  if (opt.primary) {
    add(changes, 'p', '', '正在使用手动主轨。切回自动剪点后，再调整节奏或建议删除区间。')
    add(changes, 'button', '', '恢复自动剪点').onclick = () => {
      const next = { ...opt }
      delete next.primary
      revise(next)
    }
    $('custom').hidden = true
    return
  }
  $('custom').hidden = false
  if (!draft?.proposals.length) add(changes, 'p', '', '没有建议删除的区间。')
  const selectedCuts = new Set(chat.references().map((r) => r.decision))
  for (const item of draft?.proposals || []) {
    const row = add(changes, 'div', 'proposal')
    row.dataset.ref = 'decision/' + item.id
    row.classList.toggle('referenced', selectedCuts.has(item.id))
    add(row, 'button', '', clock(item.start) + ' → ' + clock(item.end)).onclick = () =>
      seek('source', Math.max(0, item.start - 0.5))
    const label = add(row, 'label', ''),
      input = add(label, 'input', '')
    input.type = 'checkbox'
    input.checked = !item.blocked
    input.disabled = !!item.blocked && !['已恢复', '待确认重录'].includes(item.blocked)
    add(label, 'span', '', item.reason)
    if (item.blocked) add(row, 'small', '', item.blocked)
    input.onchange = () => {
      const next = { ...opt },
        ids = new Set(opt.restore)
      if (input.checked && item.blocked === '待确认重录') {
        for (const p of draft.proposals) if (p.type === 'retake' && p.blocked) ids.add(p.id)
        next.dedupe = true
      }
      if (input.checked) ids.delete(item.id)
      else ids.add(item.id)
      next.restore = [...ids]
      revise(next)
    }
  }
}
const artNames = {
  '': '自动',
  speaker: '仅字幕',
  label: '标题条',
  metric: '数字',
  chapter: '章节',
  question: '提问',
  quote: '引语',
  compare: '对照',
  steps: '分项',
  punch: '收尾',
  checklist: '核对清单',
  flow: '流程图',
  duo: '分工',
  switch: '开关',
  stamp: '批注',
}
for (const [key, name] of Object.entries(artNames)) add($('artKind'), 'option', '', name).value = key
let editingCue
function artForm() {
  const kind = $('artKind').value
  for (const id of ['artTitleRow', 'artKeyRow', 'artHoldRow', 'artTimeRow'])
    $(id).hidden = !kind || kind === 'speaker'
  $('artLinesRow').hidden = ![
    'chapter',
    'steps',
    'compare',
    'flow',
    'duo',
    'switch',
    'stamp',
    'checklist',
  ].includes(kind)
  $('artLines').placeholder =
    {
      stamp: '第一行划掉，第二行写批注',
      duo: '每行一组，如「拍摄：全景和细节」',
      switch: '开关上方的短标题',
    }[kind] || '每行一项，最多 3 行'
}
$('artKind').onchange = artForm
function editArt(cue) {
  const item = opt.art?.find((x) => x.cue === cue.id)
  editingCue = cue.id
  $('artSource').textContent = opt.edits?.[cue.id] ?? cue.text
  $('artKind').value = item?.kind || ''
  $('artTitle').value = item?.title || ''
  $('artLines').value = item?.lines?.join('\n') || ''
  $('artKey').value = item?.highlight || ''
  $('artHold').value = item?.hold ?? ''
  $('artTime').value = item?.seconds ?? ''
  artForm()
  $('artDialog').showModal()
}
$('artForm').onsubmit = async (e) => {
  e.preventDefault()
  const kind = $('artKind').value,
    title = $('artTitle').value.trim(),
    highlight = $('artKey').value.trim()
  const lines = $('artLines')
    .value.trim()
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean)
  const list = (opt.art || []).filter((x) => x.cue !== editingCue)
  if (kind) {
    const entry = { kind, cue: editingCue }
    if (kind !== 'speaker') {
      if (title) entry.title = title
      if ($('artHold').value) entry.hold = +$('artHold').value
      if ($('artTime').value) entry.seconds = +$('artTime').value
      if (highlight) entry.highlight = highlight
      if (lines.length && !$('artLinesRow').hidden) entry.lines = lines
    }
    list.push(entry)
  }
  const next = { ...opt, art: list }
  if (!list.length) delete next.art
  if (await revise(next)) {
    $('artDialog').close()
    const current = draft.captions.find((c) => c.id === editingCue)
    if (current) seek('cut', Math.min(current.end - 0.01, current.start + 0.48))
    document.querySelector('[data-cue="' + editingCue + '"]')?.scrollIntoView({ block: 'nearest' })
  }
}
function captions() {
  $('textList').replaceChildren()
  if (!state.analysis?.cues.length) add($('textList'), 'p', '', '可在导入视频时附上 SRT 字幕。')
  const visible = new Set(draft?.captions.map((c) => c.id))
  const selectedCues = new Set(chat.references().map((r) => r.cue))
  for (const cue of state.analysis?.cues || []) {
    const row = add($('textList'), 'div', 'cue' + (visible.has(cue.id) ? '' : ' deleted'))
    row.dataset.cue = cue.id
    row.classList.toggle('referenced', selectedCues.has(cue.id))
    add(row, 'button', '', clock(cue.start)).onclick = () => seek('source', cue.start)
    if (state.analysis.guidance?.uncertain?.includes(cue.id)) add(row, 'small', 'listenAgain', '建议复听')
    if (visible.has(cue.id) && draft?.storyboard?.style === 'studio') {
      const dir = draft.storyboard.scenes.find((m) => m.cue === cue.id)
      const change = add(row, 'button', 'cueArt', artNames[dir?.kind || 'speaker'])
      change.title = '字幕动效'
      change.setAttribute('aria-label', '第 ' + cue.id + ' 句字幕动效')
      change.onclick = () => editArt(cue)
    }
    const field = add(row, 'textarea', '')
    field.rows = 2
    field.maxLength = 1000
    field.value =
      opt.edits?.[cue.id] ??
      (opt.scriptCorrections !== false ? state.analysis.guidance?.edits[cue.id] : null) ??
      cue.text
    let remembered = false
    field.disabled = state.status === 'working'
    field.onfocus = () => {
      if (state.selection?.cue !== cue.id)
        editor.chooseCaption(draft?.captions?.find((x) => x.id === cue.id))
    }
    field.onblur = () => {
      remembered = false
    }
    field.oninput = () => {
      if (!remembered) {
        editor.rememberText()
        remembered = true
      }
      editCaption(opt, cue.id, field.value)
      draft = { ...draft, captions: captionsFor(state.analysis, draft.spans, opt) }
      draft.storyboard = storyboard(draft, opt, state.analysis.meta)
      viewer.reviseTitles(draft)
      row.classList.toggle('deleted', !draft.captions.some((c) => c.id === cue.id))
      markDirty()
      // Invalidate a boxed frame in both the host and the live service.
      // Only the reference IDs change, never send the text being typed.
      chat.select(undefined)
      if (!viewer.active() || view !== 'cut') {
        const first = draft.captions.find((c) => c.id === cue.id)
        display('cut', first?.start ?? viewer.time())
      } else draw()
    }
  }
}
function markDirty() {
  dirty = true
  document.body.classList.add('draft')
  $('swarm').disabled = $('replay').disabled = true
  $('apply').disabled = false
  $('apply').classList.add('primary')
  $('apply').textContent = incoming ? '核对协作更新' : '应用修改'
}
async function revise(next) {
  try {
    await editor.revise(next)
    return true
  } catch (e) {
    toast(e.message)
    prefs()
    decisions()
    $('versions').value = String(state.version)
    return false
  }
}
for (const id of ['look', 'music', 'voice', 'camera'])
  $(id).onchange = () => {
    const next = { ...opt },
      k = id === 'look' ? 'style' : id
    if ($(id).value) next[k] = $(id).value
    else delete next[k]
    revise(next)
  }
for (const k of ['trim', 'sfx', 'pace', 'mode', 'target', 'dedupe', 'burn', 'scriptCorrections'])
  $(k).onchange = () => {
    const value = ['trim', 'sfx', 'dedupe', 'burn', 'scriptCorrections'].includes(k)
      ? $(k).checked
      : k === 'target'
        ? Number($(k).value)
        : $(k).value
    revise({ ...opt, [k]: value })
  }
$('custom').onsubmit = async (e) => {
  e.preventDefault()
  const [a, b] = $('custom').querySelectorAll('input')
  if (await revise({ ...opt, cuts: [...(opt.cuts || []), { start: +a.value, end: +b.value }] }))
    $('custom').reset()
}
$('versions').onchange = async () => {
  try {
    const next = await api('restore', { version: state.version, history: +$('versions').value })
    if (await revise(next)) toast('已载入历史设置。应用后另存为新版本。')
  } catch (e) {
    toast(e.message)
  }
}
function flagIncoming() {
  if (incoming) return
  incoming = true
  $('apply').textContent = '核对协作更新'
  $('apply').disabled = false
  toast('有新的协作修改。点击「核对协作更新」合并到当前草稿。')
}
function changeText(value, name) {
  if (/ · (音量|不透明度)$/.test(name)) return Math.round((value ?? 1) * 100) + '%'
  if (value === undefined) return '已移除'
  if (Array.isArray(value)) return value.length + ' 项'
  if (value?.track)
    return value.track.toUpperCase() + ' · 第 ' + value.at + ' 帧起 · ' + value.frames + ' 帧'
  return (
    {
      true: '开',
      false: '关',
      gentle: '舒缓',
      balanced: '自然',
      tight: '紧凑',
      speech: '口播',
      manual: '手动',
      montage: '风景',
    }[String(value)] ||
    String(value) ||
    '留空'
  )
}
function chooseConflict(detail, whole = false, differences = []) {
  const dialog = $('conflicts')
  $('conflictDetail').textContent = detail
  const comparison = $('comparisons')
  comparison.replaceChildren()
  for (const item of differences) {
    const line = add(comparison, 'section', '')
    add(line, 'b', '', item.name)
    add(line, 'p', '', '我的　' + changeText(item.mine, item.name))
    add(line, 'p', '', '协作　' + changeText(item.other, item.name))
  }
  $('acceptMine').textContent = whole ? '仅用我的草稿' : '冲突处用我的'
  $('acceptOther').textContent = whole ? '仅用协作版' : '冲突处用协作版'
  dialog.returnValue = ''
  return new Promise((resolve) => {
    dialog.onclose = () => resolve(dialog.returnValue)
    dialog.showModal()
  })
}
async function reconcile() {
  const local = opt,
    key = JSON.stringify(opt),
    project = state.id
  const fresh = await api('state', null, project)
  if (!fresh.id || fresh.status === 'working') throw Error('请等当前任务完成后核对')
  if (fresh.problem) throw Error(fresh.problem)
  const merge = (preference) => combineDraft(state.options, local, fresh.options, preference)
  const { conflicts, options, differences } = merge('mine')
  let combined = options
  if (conflicts.length) {
    const pref = await chooseConflict(
      '有 ' + conflicts.length + ' 处需要选择。其他修改将自动合并，核对后再应用。',
      false,
      differences
    )
    if (!['mine', 'other'].includes(pref)) return
    if (pref === 'other') combined = merge('other').options
  }
  const validate = (next) =>
    api('preview', { options: next, version: fresh.version, revision: fresh.revision }, project)
  let data
  try {
    data = await validate(combined)
  } catch (error) {
    if (error.status !== 400) throw error
    const answer = await chooseConflict(
      '这两份草稿无法一起使用。' + error.message + '。请选择一份预览，原成片会保留。',
      true
    )
    if (!['mine', 'other'].includes(answer)) return
    combined = answer === 'mine' ? local : fresh.options
    data = await validate(combined)
  }
  if (state.id !== project || JSON.stringify(opt) !== key) throw Error('草稿刚有变化，请重新核对')
  const pos = viewer.time()
  stop()
  state = fresh
  clientId = project
  events = fresh.events
  draft = data
  opt = structuredClone(combined)
  incoming = false
  dirty = true
  refresh()
  markDirty()
  display('cut', pos)
  $('summary').textContent = '合并预览 · ' + data.duration.toFixed(2) + ' 秒'
  toast('已载入合并预览，核对后应用即可另存新版本。')
}
$('apply').onclick = async () => {
  try {
    if (incoming) return await reconcile()
    $('apply').disabled = true
    stop()
    video.pause()
    saving = true
    submitted = { id: state.id, version: state.version, opt: structuredClone(opt), draft }
    await api('render', { options: opt, version: state.version })
    dirty = false
    await load(state.id)
    saving = false
  } catch (e) {
    saving = false
    submitted = undefined
    if (e.status === 409) flagIncoming()
    else toast(e.message)
    $('apply').disabled = false
  }
}
let hideSwarm,
  showPublished = false,
  saving = false
function stop() {
  if (hideSwarm) {
    showPublished = false
    hideSwarm()
    hideSwarm = null
    video.pause()
    $('swarm').querySelector('span').textContent = '协作剪辑'
    $('swarm').setAttribute('aria-label', '协作剪辑')
    $('phase').textContent = ''
    $('status').textContent = '已完成 · v' + state.version
    summary()
  }
  clearTimeout(timer)
  clear()
  $('audio').style.opacity = 1
  if (!replaying) return
  replaying = false
  progress = 0
  $('replay').querySelector('span').textContent = '事件回放'
  $('phase').textContent = ''
  $('status').textContent = '已完成 · v' + state.version
  $('log').replaceChildren()
  events.slice(-40).forEach((e) => note(e))
  summary()
  draw()
}
function runReplay() {
  unlock()
  if (replaying) {
    stop()
    display('cut')
    return
  }
  if (hideSwarm) stop()
  if (!state.edit) return
  const tasks = schedule(events)
  replaying = true
  tab('activity')
  video.pause()
  $('zoom').value = 1
  $('tracks').style.width = '100%'
  display('source')
  $('status').textContent = '协作回放 · 按工种慢放'
  $('replay').querySelector('span').textContent = '结束回放'
  $('log').replaceChildren()
  crew()
  $('activity').scrollTop = 0
  const start = performance.now()
  for (const el of document.querySelectorAll('#marks .block,#subs .block')) el.style.opacity = 0.12
  const tick = () => {
    if (!replaying) return
    const age = performance.now() - start
    while (tasks.length && tasks[0].at <= age) {
      const { phase, e } = tasks.shift()
      if (phase >= 2 && progress < 2) {
        display('cut')
        for (const el of document.querySelectorAll('.block')) el.style.opacity = 0.12
        $('audio').style.opacity = 0.55
      }
      progress = phase
      $('phase').textContent = ['并行分析', '合并剪点', '铺放片段', '导出检查'][phase]
      note(e, true)
      if (e.action === 'cue' || e.action === 'place') {
        for (const el of $('subs').children) if (el.title === e.label) el.style.opacity = 1
      }
      if (phase === 1) for (const el of $('marks').children) if (el.title === e.label) el.style.opacity = 1
      if (e.action === 'splice') {
        const i = state.edit.spans.findIndex((s) => s.from === e.span.from)
        for (const id of ['marks', 'shots']) if ($(id).children[i]) $(id).children[i].style.opacity = 1
        video.currentTime = e.span.output + 0.18
      }
      if (e.role === 'vision' && phase === 0) video.currentTime = e.time
      if (e.action === 'render') {
        $('audio').style.opacity = 1
        video.currentTime = Math.min(e.time, current() - 0.04)
      }
    }
    if (age < 11900) timer = setTimeout(tick, 35)
    else {
      stop()
      display('cut', Math.min(1, current() / 2))
    }
  }
  tick()
}
$('replay').onclick = runReplay
$('swarm').onclick = async () => {
  if (hideSwarm) {
    stop()
    return
  }
  if (!state.edit) return
  stop()
  unlock()
  $('activity').scrollTop = 0
  $('zoom').value = 1
  $('tracks').style.width = '100%'
  showPublished = true
  display('cut')
  $('phase').textContent = '读取时间线'
  $('status').textContent = '剪辑回放 · 按操作重排'
  $('swarm').querySelector('span').textContent = '结束剪辑回放'
  $('swarm').setAttribute('aria-label', '结束剪辑回放')
  $('log').replaceChildren()
  video.pause()
  const steps = schedule(events).map(({ at, e }) => ({ at: at / 11900, e }))
  hideSwarm = swarm({
    video,
    bin,
    edit: state.edit,
    analysis: state.analysis,
    img,
    notify: toast,
    click: beep,
    steps,
    show: (e) => note(e),
    onEnd: () => {
      stop()
      if (video.currentTime < current() - 0.25) video.play().catch(() => {})
    },
  })
}
let exporting
$('playbackForm').oninput = () => {
  $('playResult').replaceChildren()
}
$('playbackForm').onsubmit = async (e) => {
  e.preventDefault()
  const target = exporting
  if (!target || target.busy) return
  const { id, version } = target
  const from = +$('playFrom').value,
    duration = +$('playDuration').value,
    clicks = $('playClicks').checked
  const button = $('makePlayback'),
    output = $('playResult')
  target.busy = true
  button.disabled = true
  output.textContent = '正在本机生成…'
  try {
    const data = await api('playback', { version, from, duration, clicks }, id)
    if (target !== exporting) return
    output.replaceChildren()
    const a = add(output, 'a', '', '下载回放 · ' + data.duration.toFixed(2) + ' 秒 · ' + data.fps + ' fps')
    a.href = q('playback', id) + '&file=' + data.file + '&download'
    a.download = ''
    add(a, 'span', '', '↓')
  } catch (e) {
    if (target === exporting) output.textContent = e.message
  } finally {
    target.busy = false
    if (target === exporting) button.disabled = false
  }
}
$('download').onclick = () => {
  $('outInfo').textContent =
    'v' +
    state.version +
    ' · ' +
    state.edit.duration.toFixed(2) +
    ' 秒' +
    (dirty ? ' · 未应用的更改不包含在内' : '')
  $('links').replaceChildren()
  $('recordsFiles').replaceChildren()
  $('exportFiles').open = false
  if (exporting?.id !== state.id || exporting?.version !== state.version) {
    exporting = { id: state.id, version: state.version }
    $('playbackExport').open = false
    $('makePlayback').disabled = false
    $('playFrom').value = 0
    $('playFrom').max = Math.max(0, state.edit.duration - 0.3).toFixed(2)
    $('playDuration').value = Math.max(0.3, Math.min(23, state.edit.duration)).toFixed(2)
    $('playClicks').checked = $('fx').getAttribute('aria-pressed') !== 'false'
    $('playResult').replaceChildren()
  }
  for (const [path, title] of [
    ['cut.mp4', '视频  /  MP4'],
    ['captions.srt', '字幕  /  SRT'],
    ['timeline.xml', '时间线  /  XML · 含本地路径'],
    ['edit.json', '剪辑清单  /  JSON'],
    ['actions.json', '时间线操作  /  JSON'],
    ['events.json', '执行日志  /  JSON'],
    ['verification.json', '音画校验  /  JSON'],
    ...(state.edit.storyboard ? [['storyboard.json', '动效与配乐  /  JSON']] : []),
  ]) {
    if (path === 'captions.srt' && !state.edit.captions.length) continue
    const a = add($(path.endsWith('.json') ? 'recordsFiles' : 'links'), 'a', '', title)
    a.href = q(path) + '&download'
    a.download = ''
    add(a, 'span', '', '↓')
  }
  $('exports').showModal()
}
$('buildMontage').onclick = () => {
  if (dirty) return toast('请先应用当前修改，再组接新项目')
  if (state.status === 'working' || !state.analysis) return toast('请等当前项目完成')
  stop()
  video.pause()
  bin.hide()
  const items = bin.all().filter((t) => t.status === 'ready' && t.kind === 'video')
  const list = $('takeList'),
    form = $('montageForm'),
    dialog = $('montageDialog')
  const rows = items.map((item) => ({
    item,
    checked: !(item.main && (state.demo || state.analysis.reel) && items.length > 2),
  }))
  const project = state.id,
    submit = form.querySelector('[type=submit]')
  function count() {
    const chosen = rows.filter((r) => r.checked)
    const duration = chosen.reduce((n, r) => n + r.item.duration, 0)
    const tooMany = chosen.length > 24
    const tooShort = chosen.some((r) => r.item.duration < 0.5)
    const minimum = chosen.reduce((n, r) => n + Math.min(0.8, r.item.duration), 0)
    const limit = Number($('reelSeconds').value) + 0.001 < minimum
    $('reelInfo').textContent = tooMany
      ? '单次最多 24 条'
      : tooShort
        ? '所选视频需要每条至少半秒'
        : chosen.length < 2
          ? '请至少选择 2 条视频'
          : limit
            ? '目标秒数过短，请为每条留出 0.8 秒'
            : chosen.length + ' 条视频 · 可用 ' + duration.toFixed(1) + ' 秒 · 画幅不一致时居中裁切'
    submit.disabled = tooMany || tooShort || chosen.length < 2 || limit
  }
  function drawList() {
    list.replaceChildren()
    rows.forEach((row, i) => {
      const { item } = row
      const line = add(list, 'div', 'takeRow')
      const label = add(line, 'label', '')
      const box = add(label, 'input', '')
      box.type = 'checkbox'
      box.checked = row.checked
      box.onchange = () => {
        row.checked = box.checked
        count()
      }
      add(label, 'img', '').src = bin.poster(item)
      add(label, 'span', '', item.name).title = item.name
      add(line, 'small', '', compact(item.duration))
      for (const [delta, text] of [
        [-1, '↑'],
        [1, '↓'],
      ]) {
        const button = add(line, 'button', 'plain', text)
        button.type = 'button'
        button.setAttribute('aria-label', (delta < 0 ? '上移 ' : '下移 ') + item.name)
        button.disabled = !rows[i + delta]
        button.onclick = () => {
          rows.splice(i, 1)
          rows.splice(i + delta, 0, row)
          const previous = list.scrollTop
          drawList()
          list.scrollTop = previous
          list.children[i + delta].scrollIntoView({ block: 'nearest' })
        }
      }
    })
    count()
  }
  $('reelSeconds').oninput = count
  form.onsubmit = async (e) => {
    e.preventDefault()
    submit.disabled = true
    try {
      if (project !== state.id) throw Error('项目已切换，请重新选择')
      const clips = rows
        .filter((r) => r.checked)
        .map(({ item }) => ({ asset: item.id, revision: item.revision }))
      const { id } = await api(
        'montage',
        {
          clips,
          target: +$('reelSeconds').value,
          aspect: $('reelAspect').value,
          music: $('reelMusic').value,
        },
        project
      )
      dialog.close()
      history.replaceState(null, '', '?project=' + project)
      history.pushState(null, '', '?project=' + id)
      pinned = clientId = id
      await load(id)
    } catch (err) {
      $('reelInfo').textContent = err.message
      submit.disabled = false
    }
  }
  drawList()
  dialog.showModal()
}
window.addEventListener('popstate', () => {
  pinned = new URLSearchParams(location.search).get('project')
  if (dirty) {
    history.pushState(null, '', '?project=' + clientId)
    pinned = clientId
    return toast('请先应用当前修改，再切换项目')
  }
  load(pinned)
})
$('import').onclick = () => {
  stop()
  video.pause()
  $('upload').showModal()
}
document.querySelectorAll('[data-close]').forEach((b) => (b.onclick = () => b.closest('dialog').close()))
$('demo').onclick = async () => {
  try {
    stop()
    video.pause()
    const r = await api('demo', {})
    pinned = null
    clientId = r.id
    load(r.id)
  } catch (e) {
    toast(e.message)
  }
}
$('importMode').onchange = () => {
  $('noiseLabel').hidden = ['manual', 'montage'].includes($('importMode').value)
}
$('guide').onchange = () => {
  $('guideLines').hidden = !$('guide').files[0]
  if ($('guideLines').hidden) $('scriptCaptions').checked = false
}
$('uploadForm').onsubmit = async (e) => {
  e.preventDefault()
  const submit = e.target.querySelector('[type=submit]')
  submit.disabled = true
  try {
    const file = $('file').files[0],
      srt = $('srt').files[0],
      guide = $('guide').files[0]
    if (guide && guide.size > 80000) throw Error('提词稿请控制在 80 KB 以内')
    if ((guide || $('removeRetakes').checked) && !srt && !$('asr').checked)
      throw Error('提词稿或重录识别需要带时间的 SRT 或本地转写')
    if (srt && srt.size > 2e6) throw Error('字幕文件过大')
    if (srt && $('asr').checked) throw Error('SRT 和自动转写请选择其一')
    if ((srt || $('asr').checked) && $('importMode').value === 'montage')
      throw Error('画面集锦适合无对白素材，请切到口播精剪')
    const present = $('importMode').value === 'present'
    if (present && !(srt || $('asr').checked)) throw Error('口播成片需要 SRT 或本地语音转写')
    $('uploadMsg').textContent = '正在读取本地文件…'
    const response = await fetch('upload?name=' + encodeURIComponent(file.name), {
      method: 'POST',
      body: file,
      headers: { 'X-Cocut': '1' },
    })
    const result = await response.json()
    if (!response.ok) throw Error(result.error)
    await api(
      'start',
      {
        options: {
          mode: present ? 'speech' : $('importMode').value,
          ...(present ? { style: 'studio', pace: 'spoken', trim: true } : {}),
          dedupe: $('removeRetakes').checked,
          burn: !!srt || $('asr').checked,
        },
        subtitle: srt ? await srt.text() : '',
        script: guide ? await guide.text() : '',
        scriptCaptions: !!guide && $('scriptCaptions').checked,
        threshold: +$('noiseFloor').value,
        asr: $('asr').checked,
      },
      result.id
    )
    pinned = null
    clientId = result.id
    $('upload').close()
    $('uploadMsg').textContent = ''
    e.target.reset()
    $('guideLines').hidden = true
    $('noiseLabel').hidden = false
    load(clientId)
  } catch (e) {
    $('uploadMsg').textContent = e.message
  } finally {
    submit.disabled = false
  }
}
function refresh() {
  const working = state.status === 'working',
    a = state.analysis
  document
    .querySelectorAll(
      '.prefs input,.prefs select,#versions,#apply,#replay,#source,#cutView,#download,#import,#demo,#buildMontage'
    )
    .forEach((el) => (el.disabled = working))
  $('versions').replaceChildren()
  for (let i = state.version; i >= 1; i--) {
    const item = add($('versions'), 'option', '', 'v' + i)
    item.value = i
  }
  $('versions').disabled = working || state.version < 2
  $('apply').disabled = working || !!state.edit || !a
  $('apply').textContent = state.edit ? '应用修改' : '导出第一版'
  $('apply').classList.toggle('primary', !state.edit)
  $('download').disabled =
    $('swarm').disabled =
    $('replay').disabled =
    $('cutView').disabled =
      !state.edit || working
  $('cutView').disabled = !output() || working
  $('source').disabled = !a
  $('asrLabel').hidden = !state.allowAsr
  $('name').textContent = state.demo ? '山色初晓' : (state.name || '新项目').replace(/\.[^.]*$/, '')
  $('infoTitle').textContent = state.name || '可剪 Cocut'
  document.body.classList.toggle('working', working)
  document.body.classList.toggle('pending', !!state.pending?.length)
  if (!dirty) document.body.classList.remove('draft')
  $('hint').hidden = !working && !!a
  $('hint').textContent = working ? '正在处理素材…' : '导入视频开始剪辑'
  $('status').textContent = working
    ? '正在执行'
    : state.status === 'error'
      ? '任务中止'
      : state.version
        ? '已完成 · v' + state.version
        : '等待确认'
  if (working) add($('status'), 'button', '', '取消任务').onclick = () => api('cancel', {})
  if (state.error) {
    toast(state.error)
    $('hint').textContent = '处理失败，请检查素材和剪辑设置'
  }
  $('log').replaceChildren()
  crew()
  events.slice(-40).forEach((e) => note(e))
  populate()
  editor.reset()
  prefs()
  decisions()
  captions()
  if (a) {
    display(state.edit || state.pending?.length ? 'cut' : 'source')
    if (!working) summary()
    if (state.pending?.length && !working) {
      $('status').textContent = '有 ' + state.pending.length + ' 个角色的提案 · r' + state.revision
      $('summary').textContent = '待应用 · 预计 ' + (state.draft?.duration ?? 0).toFixed(2) + ' 秒'
      $('apply').textContent = '应用协作提案'
      $('apply').disabled = !!state.problem
      $('apply').classList.add('primary')
    }
    if (state.problem) toast(state.problem)
  } else {
    video.removeAttribute('src')
    video.load()
    draw()
  }
}
async function load(id) {
  const rid = ++refreshId
  try {
    const value = await api('state', null, id || '')
    if (rid !== refreshId || !value.id) return
    if (dirty && !saving && state.id === value.id && state.status !== 'working') {
      if (value.revision !== state.revision || value.version !== state.version) flagIncoming()
      return
    }
    stop()
    const changedProject = state.id !== value.id
    if (
      !changedProject &&
      state.version === value.version &&
      state.revision === value.revision &&
      chat.references().length
    )
      value.selection = state.selection
    state = value
    clientId = value.id
    events = value.events
    opt = structuredClone(value.options || {})
    draft = value.draft || value.edit
    dirty = false
    incoming = false
    if (submitted?.id === value.id && value.status !== 'working') {
      if (submitted.version === value.version && value.error) {
        opt = submitted.opt
        draft = submitted.draft
        dirty = true
      }
      submitted = undefined
    }
    refresh()
    if (changedProject && value.selection && document.body.classList.contains('properties'))
      tab(value.selection.cue != null ? 'script' : 'inspector')
    if (dirty) markDirty()
    return true
  } catch (e) {
    toast(e.message)
  }
}
let pinned = new URLSearchParams(location.search).get('project')
const channel = new EventSource('events?client=' + client)
channel.onmessage = (msg) => {
  const { id, type, event } = JSON.parse(msg.data)
  if (pinned && pinned !== id) return
  if (type === 'editor') {
    if (id === clientId) void respond(id, event)
    return
  }
  if (type === 'released') {
    if (id === clientId) chat.released(event.selectionId)
    return
  }
  if (['mirror', 'mirror-ack', 'restrict', 'browser-selection'].includes(type)) {
    if (id === clientId) chat.peerMessage(type, event)
    return
  }
  if (type === 'asset' || type === 'selection') {
    // A delayed echo of the previous click can't move the inspector in this tab.
    if (type === 'selection' && chat.references().length) return
    if (id === clientId) bin.receive(type, event)
    return
  }
  if (type === 'proposals') {
    if (id !== clientId) return
    if (dirty) return flagIncoming()
    const before = draft
    load(id).then((loaded) => {
      if (loaded && !state.problem && !showPublished) editor.reconcile(before)
    })
    return
  }
  if (type === 'state') {
    if (dirty && state.status !== 'working' && !saving) {
      if (id === clientId) flagIncoming()
      return
    }
    load(id)
    return
  }
  if (id !== clientId) return
  if (event && event.seq > events.length) {
    events.push(event)
    note(event, true)
    if (
      event.action === 'asset' &&
      !draft?.layers?.some((c) => c.id === event.layer.id && c.asset === event.layer.asset)
    )
      editor.deliver([event.layer])
    if (['render', 'start', 'select'].includes(event.action)) $('hint').textContent = event.label
  }
}
channel.onopen = async () => {
  $('phase').textContent = ''
  if (!replaying && !hideSwarm) {
    await load(dirty ? clientId : pinned)
    chat.reconnect()
  }
}
channel.onerror = () => {
  chat.disconnected()
  $('phase').textContent = '正在重连…'
}
crew()
load(pinned)

const bridge = installContext(
  () => ({
    ...readContext(),
    references: chat.references(),
    images: chat.images(),
    selectionId: chat.selectionId(),
    blocked: incoming || saving || showPublished || replaying || !!document.querySelector('dialog[open]'),
    options: opt,
  }),
  editor.preview,
  chat.readByAgent
)

async function respond(id, { request, selectionId, edit, until }) {
  if (!Number.isFinite(until) || Date.now() >= until) return
  let result, error
  try {
    if (selectionId !== chat.selectionId()) throw Error('引用已经变化，请确认当前选区')
    result = edit ? await bridge.preview(edit, { request, until }) : await bridge.selection({ selectionId })
    if (edit) await chat.flushed()
  } catch (e) {
    error = e.message
  }
  await api('editor-result', { client, request, result, error }, id).catch(() => {})
}
