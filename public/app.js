import { swarm } from './swarm.js'
import { roles, schedule, clear, point, unlock, beep } from './replay.js'
const $ = (s) => document.getElementById(s),
  video = $('movie')
let state = {},
  opt = {},
  view = 'cut',
  draft,
  events = [],
  timer,
  dirty = false,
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
const clock = (t) => {
  t = Math.max(0, t || 0)
  return String(Math.floor(t / 60)).padStart(2, '0') + ':' + (t % 60).toFixed(2).padStart(5, '0')
}
const compact = (t) => clock(t).split('.')[0]
const current = () => (view === 'source' ? state.analysis?.meta.duration : state.edit?.duration)
const variant = () => (view === 'source' ? state.analysis?.cues : state.edit?.captions)
const img = (i) => q('thumb-' + String(i + 1).padStart(3, '0') + '.jpg')
function toast(message) {
  clearTimeout(toastTimer)
  $('toast').textContent = message
  $('toast').hidden = false
  toastTimer = setTimeout(() => ($('toast').hidden = true), 5600)
}
async function api(route, payload, id) {
  if (payload && ['preview', 'render', 'restore'].includes(route))
    payload = { ...payload, revision: state.revision || 0 }
  const init = payload ? { method: 'POST', headers: { 'X-Cocut': '1' }, body: JSON.stringify(payload) } : {}
  const r = await fetch(q(route, id), init),
    data = await r.json()
  if (!r.ok) throw Error(data.error || '操作失败')
  return data
}
function tab(id) {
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
    master: e ? e.spans.length + ' 段 · 已校验' : '等待确认',
  }
  for (const m of $('crew').children) {
    m.classList.remove('busy')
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
function populate() {
  const a = state.analysis
  $('bank').replaceChildren()
  if (!a) return
  $('sourceInfo').textContent = clock(a.meta.duration) + '  /  ' + a.meta.width + '×' + a.meta.height
  $('spec').textContent = a.meta.height + 'p  ·  ' + Number(a.meta.fps.toFixed(2)) + ' fps'
  $('compare').textContent = state.edit
    ? a.meta.duration.toFixed(1) + 's → ' + state.edit.duration.toFixed(1) + 's'
    : ''
  const n = Math.min(6, a.thumbs.length)
  for (let i = 0; i < n; i++) {
    const item = a.thumbs[Math.floor(((i + 0.35) * a.thumbs.length) / n)],
      button = add($('bank'), 'button', 'thumb')
    button.style.backgroundImage = 'url("' + img(item.index) + '")'
    button.dataset.time = item.time
    button.title = '原片 ' + clock(item.time)
    add(button, 'span', '', compact(item.time))
    button.onclick = () => seek('source', item.time)
  }
}
function block(track, cls, start, length, total, text) {
  const item = add($(track), 'div', 'block ' + cls, text)
  item.style.left = (100 * start) / total + '%'
  item.style.width = (100 * length) / total + '%'
  return item
}
function draw() {
  const a = state.analysis,
    e = view === 'source' ? draft : state.edit,
    d = current()
  for (const id of ['ruler', 'marks', 'subs', 'shots']) $(id).replaceChildren()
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
  const ticks = Math.max(3, Math.floor($('tracks').clientWidth / 85))
  for (let i = 0; i < ticks; i++)
    add($('ruler'), 'span', '', d < ticks ? clock((d * i) / ticks) : compact((d * i) / ticks)).style.left =
      (i * 100) / ticks + '%'
  const source = view === 'source',
    spans = source ? [{ start: 0, output: 0, duration: d }] : e.spans
  if (source) {
    for (const r of e?.proposals || [])
      if (!r.blocked) block('marks', 'mark remove', r.start, r.end - r.start, d, '删').title = r.reason
  } else
    spans.forEach((s, i) => {
      block('marks', 'mark', s.output, s.duration, d, '↳ ' + clock(s.start)).title =
        '原片 ' + clock(s.start) + ' – ' + clock(s.end)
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
    add(shot, 'span', '', String(i + 1).padStart(2, '0'))
    const W = canvas.width,
      H = canvas.height,
      x = (s.output / d) * W,
      w = (s.duration / d) * W
    ctx.fillStyle = '#183d46'
    ctx.fillRect(x, 0, w - 3, H)
    ctx.fillStyle = '#56baca'
    for (let j = 0; j < w - 3; j += 5) {
      const idx = Math.floor(((s.start + (s.duration * j) / w) / a.meta.duration) * a.audio.wave.length)
      const height = Math.max(2, ((a.audio.wave[idx] || 0) * H) / 105)
      ctx.fillRect(x + j, (H - height) / 2, 3, height)
    }
  }
  sync()
}
function sync() {
  const t = video.currentTime || 0,
    d = current() || 0
  $('now').textContent = clock(t)
  $('total').textContent = ' / ' + clock(d)
  $('needle').style.left = Math.min(99.98, (t / (d || 1)) * 100) + '%'
  const cue = variant()?.find((c) => c.start <= t && t < c.end)
  $('caption').textContent = (view === 'source' || !state.published?.burn) && cue ? cue.text : ''
  const span = state.edit?.spans.findLast((s) => s.output <= t)
  const at = view === 'source' || !span ? t : span.start + t - span.output
  const active = [...$('bank').children].findLast((b) => +b.dataset.time <= at) || $('bank').firstChild
  for (const b of $('bank').children) b.classList.toggle('active', b === active)
}
function display(mode, time = 0) {
  view = mode === 'cut' && state.edit ? 'cut' : 'source'
  $('source').classList.toggle('on', view === 'source')
  $('cutView').classList.toggle('on', view === 'cut')
  const src = q(view === 'source' ? 'source' : 'cut.mp4')
  if (video.getAttribute('src') !== src) {
    video.src = src
    video.load()
  }
  video.currentTime = Math.max(0, Math.min(time, (current() || 0.1) - 0.01))
  draw()
}
function seek(mode, time) {
  stop()
  display(mode, time)
}
function swap(mode) {
  if (mode === view) return
  const t = video.currentTime,
    s = state.edit?.spans.findLast((x) => (mode === 'source' ? x.output : x.start) <= t)
  seek(
    mode,
    s ? (mode === 'source' ? s.start + t - s.output : s.output + Math.min(t - s.start, s.duration)) : 0
  )
}
$('source').onclick = () => swap('source')
$('cutView').onclick = () => swap('cut')
function toggle() {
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
  const list = (state.edit?.spans || []).map((s) => (view === 'source' ? s.start : s.output))
  seek(
    view,
    forward
      ? (list.find((x) => x > video.currentTime + 0.05) ?? current())
      : (list.findLast((x) => x < video.currentTime - 0.25) ?? 0)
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
    seek(view, video.currentTime + (e.code === 'ArrowLeft' ? -1 : 1) / (state.analysis?.meta.fps || 30))
}
$('zoom').oninput = () => {
  $('tracks').style.width = Number($('zoom').value) * 100 + '%'
  draw()
}
$('tracks').onpointerdown = (e) => {
  stop()
  const box = $('tracks').getBoundingClientRect()
  $('tracks').setPointerCapture(e.pointerId)
  const scrub = (ev) => {
    if (current())
      video.currentTime = Math.max(0, Math.min(1, (ev.clientX - box.left) / box.width)) * current()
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
  $('scriptFixLabel').hidden = !state.analysis?.guidance?.score
  $('scriptCorrections').checked = opt.scriptCorrections !== false
  $('dedupe').disabled = $('pacing').hidden || !state.analysis?.retakes.length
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
  if (!draft?.proposals.length) add(changes, 'p', '', '没有建议删除的区间。')
  for (const item of draft?.proposals || []) {
    const row = add(changes, 'div', 'proposal')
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
      const ids = new Set(opt.restore)
      if (input.checked && item.blocked === '待确认重录') {
        for (const p of draft.proposals) if (p.type === 'retake' && p.blocked) ids.add(p.id)
        opt.dedupe = true
      }
      if (input.checked) ids.delete(item.id)
      else ids.add(item.id)
      opt.restore = [...ids]
      preview()
    }
  }
}
function captions() {
  $('textList').replaceChildren()
  if (!state.analysis?.cues.length) add($('textList'), 'p', '', '可在导入视频时附上 SRT 字幕。')
  for (const cue of state.analysis?.cues || []) {
    const row = add(
      $('textList'),
      'div',
      'cue' + (draft?.captions.some((c) => c.id === cue.id) ? '' : ' deleted')
    )
    add(row, 'button', '', clock(cue.start)).onclick = () => seek('source', cue.start)
    const field = add(row, 'textarea', '')
    field.rows = 2
    field.maxLength = 1000
    field.value =
      opt.edits?.[cue.id] ??
      (opt.scriptCorrections !== false ? state.analysis.guidance?.edits[cue.id] : null) ??
      cue.text
    field.oninput = () => {
      opt.edits ??= {}
      opt.edits[cue.id] = field.value.replace(/\s+/g, ' ')
      markDirty()
    }
  }
}
function markDirty() {
  dirty = true
  $('apply').disabled = false
  $('apply').classList.add('primary')
  $('apply').textContent = '应用修改 · 新版本'
}
let previewId = 0
async function preview() {
  stop()
  const token = ++previewId
  try {
    const result = await api('preview', { options: opt, version: state.version })
    if (token !== previewId) return
    draft = result
    markDirty()
    prefs()
    decisions()
    captions()
    display('source', video.currentTime)
    $('summary').textContent = '预计 ' + draft.duration.toFixed(2) + ' 秒 · 待应用'
  } catch (e) {
    toast(e.message)
    opt = structuredClone(state.options || {})
    prefs()
    draft = state.draft || state.edit
    decisions()
    captions()
    dirty = false
    $('apply').disabled = true
    draw()
  }
}
for (const k of ['pace', 'mode', 'target', 'dedupe', 'burn', 'scriptCorrections'])
  $(k).onchange = () => {
    opt[k] = ['dedupe', 'burn', 'scriptCorrections'].includes(k)
      ? $(k).checked
      : k === 'target'
        ? Number($(k).value)
        : $(k).value
    preview()
  }
$('custom').onsubmit = (e) => {
  e.preventDefault()
  const [a, b] = $('custom').querySelectorAll('input')
  opt.cuts ??= []
  opt.cuts.push({ start: +a.value, end: +b.value })
  preview()
  e.target.reset()
}
$('versions').onchange = async () => {
  opt = await api('restore', { version: state.version, history: +$('versions').value })
  preview()
  toast('已载入历史设置。应用后另存为新版本。')
}
$('apply').onclick = async () => {
  try {
    $('apply').disabled = true
    stop()
    video.pause()
    tab('activity')
    await api('render', { options: opt, version: state.version })
    dirty = false
    await load(state.id)
  } catch (e) {
    toast(e.message)
    $('apply').disabled = false
  }
}
let hideSwarm
function stop() {
  if (hideSwarm) {
    hideSwarm()
    hideSwarm = null
    video.pause()
    $('swarm').querySelector('span').textContent = '协作剪辑'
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
  tab('activity')
  $('activity').scrollTop = 0
  $('zoom').value = 1
  $('tracks').style.width = '100%'
  display('cut')
  $('phase').textContent = '读取时间线'
  $('status').textContent = '剪辑回放 · 按操作重排'
  $('swarm').querySelector('span').textContent = '结束剪辑回放'
  $('log').replaceChildren()
  video.pause()
  const steps = schedule(events).map(({ at, e }) => ({ at: at / 11900, e }))
  hideSwarm = swarm({
    video,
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
$('download').onclick = () => {
  $('outInfo').textContent =
    'v' +
    state.version +
    ' · ' +
    state.edit.duration.toFixed(2) +
    ' 秒' +
    (dirty ? ' · 未应用的更改不包含在内' : '')
  $('links').replaceChildren()
  for (const [path, title] of [
    ['cut.mp4', '视频  /  MP4'],
    ['captions.srt', '字幕  /  SRT'],
    ['timeline.xml', '时间线  /  XML · 含本地路径'],
    ['edit.json', '剪辑清单  /  JSON'],
    ['actions.json', '时间线操作  /  JSON'],
    ['events.json', '执行日志  /  JSON'],
    ['verification.json', '音画校验  /  JSON'],
  ]) {
    if (path === 'captions.srt' && !state.edit.captions.length) continue
    const a = add($('links'), 'a', '', title)
    a.href = q(path) + '&download'
    a.download = ''
    add(a, 'span', '', '↓')
  }
  $('exports').showModal()
}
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
          mode: $('importMode').value,
          dedupe: $('removeRetakes').checked,
          burn: !!srt || $('asr').checked,
        },
        subtitle: srt ? await srt.text() : '',
        script: guide ? await guide.text() : '',
        asr: $('asr').checked,
      },
      result.id
    )
    pinned = null
    clientId = result.id
    $('upload').close()
    $('uploadMsg').textContent = ''
    e.target.reset()
    tab('activity')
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
      '.prefs input,.prefs select,#versions,#apply,#replay,#source,#cutView,#download,#import,#demo'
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
  $('source').disabled = !a
  $('asrLabel').hidden = !state.allowAsr
  $('name').textContent = state.name || '新项目'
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
  prefs()
  decisions()
  captions()
  if (a) {
    display(state.edit ? 'cut' : 'source')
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
    stop()
    state = value
    clientId = value.id
    events = value.events
    opt = structuredClone(value.options || {})
    draft = value.draft || value.edit
    dirty = false
    refresh()
  } catch (e) {
    toast(e.message)
  }
}
let pinned = new URLSearchParams(location.search).get('project')
const channel = new EventSource('events')
channel.onmessage = (msg) => {
  const { id, type, event } = JSON.parse(msg.data)
  if (pinned && pinned !== id) return
  if (type === 'proposals') {
    if (id !== clientId) return
    if (!dirty) load(id)
    else toast('新的协作提案已到达。为避免覆盖，保存前请先核对新提案。')
    return
  }
  if (type === 'state') {
    load(id)
    return
  }
  if (id !== clientId) return
  if (event && event.seq > events.length) {
    events.push(event)
    note(event, true)
    if (event.action === 'render') $('hint').textContent = event.label
  }
}
channel.onopen = () => {
  $('phase').textContent = ''
  if (!dirty && !replaying && !hideSwarm) load(pinned)
}
channel.onerror = () => {
  $('phase').textContent = '正在重连…'
}
crew()
load(pinned)
