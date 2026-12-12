import { itemAt } from './multitrack.js'
const $ = (id) => document.getElementById(id)
const el = (parent, tag, cls, text) => {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text != null) e.textContent = text
  parent.append(e)
  return e
}
export function assetBin({ get, api, q, seek, clock, toast, onSelect, onAdd, onDrag, stop, update }) {
  const bin = $('bank'),
    preview = $('assetViewer'),
    body = $('assetBody'),
    left = document.querySelector('.bin')
  const url = (item, kind = 'asset') =>
    q(kind) + '&asset=' + encodeURIComponent(item.id) + '&rev=' + item.revision
  function all() {
    const { analysis: a, assets = [], name } = get()
    const main = a
      ? [
          {
            id: 'main',
            revision: 1,
            name,
            kind: 'video',
            duration: a.meta.duration,
            main: true,
            audio: !!a.meta.audio,
            status: 'ready',
          },
        ]
      : []
    return [...main, ...assets]
  }
  function poster(item) {
    return item.main ? q('thumb-001.jpg') : url(item, 'poster')
  }
  const getItem = (id, revision) =>
    itemAt(
      all().find((t) => t.id === id),
      revision
    )
  let active = null,
    selectionWrite = Promise.resolve()
  function highlight() {
    const { selection } = get()
    for (const card of bin.children) {
      const on = selection?.asset === card.dataset.asset
      card.classList.toggle('picked', on)
      card.querySelector('.assetTile')?.setAttribute('aria-pressed', on)
    }
    const info = $('chosen')
    const item = getItem(selection?.asset)
    info.replaceChildren()
    info.hidden = !item
    if (!item) return
    const row = el(info, 'div', 'selTop')
    el(row, 'b', '', '已选中')
    el(row, 'span', 'selName', item.name).title = item.name
    const close = el(row, 'button', 'plain', '×')
    close.title = '取消选择'
    close.onclick = () => {
      hide()
      choose(null)
      onSelect(null)
    }
    const details = el(info, 'div', 'selMeta')
    if (item.codeName) el(details, 'span', 'fileTag', '</> ' + item.codeName)
    else
      el(details, 'span', 'fileTag', item.main ? '主片' : item.origin === 'local' ? '本地素材' : '关联素材')
    const copy = el(details, 'button', 'plain', '复制给 Codex')
    copy.title = '复制当前项目、素材和片段编号，粘贴到对话'
    copy.onclick = async () => {
      const text =
        '用可剪读取这个素材的当前版本和源码关联。项目 ' +
        get().id +
        '，素材 ' +
        item.id +
        (selection.clip ? '，片段 ' + selection.clip : '') +
        '。'
      try {
        await navigator.clipboard.writeText(text)
        toast('已复制素材引用，粘贴到 Codex 即可')
      } catch {
        toast('可告诉 Codex 读取可剪当前选中素材')
      }
    }
  }
  function choose(ref) {
    get().selection = ref
    highlight()
    const id = get().id
    selectionWrite = selectionWrite.then(() => api('selection', ref, id)).catch((e) => toast(e.message))
  }
  function hide() {
    preview.hidden = true
    active = null
    for (const media of body.querySelectorAll('audio,video')) {
      media.pause()
      media.removeAttribute('src')
      media.load()
    }
    body.replaceChildren()
  }
  function view(item) {
    stop()
    $('movie').pause()
    const old = body.querySelector('video,audio')
    const time = active === item.id ? (old?.currentTime ?? 0) : 0,
      resume = active === item.id && old && !old.paused
    hide()
    if (!item.revision) return
    active = item.id
    preview.hidden = false
    $('assetTop').querySelector('span').textContent = '素材预览  /  ' + item.name
    if (item.kind === 'audio') el(body, 'img', 'soundPoster').src = poster(item)
    const node = el(body, item.kind === 'image' ? 'img' : item.kind, '')
    node.onerror = () => {
      if (active === item.id) toast('浏览器暂时无法播放此编码，缩略图与导出仍可用')
    }
    if (item.kind !== 'image') {
      node.playsInline = true
      node.controls = true
      node.onloadedmetadata = () => {
        if (time) node.currentTime = Math.min(time, Math.max(0, node.duration - 0.01))
        if (resume) node.play().catch(() => {})
      }
    }
    node.src = item.main ? q('source') : url(item)
  }
  function draw() {
    bin.replaceChildren()
    const list = all()
    $('assetCount').textContent = String(list.length)
    $('buildMontage').hidden = list.filter((t) => t.status === 'ready' && t.kind === 'video').length < 2
    for (const item of list) {
      const card = el(bin, 'div', 'assetCard ' + item.origin)
      card.dataset.asset = item.id
      const button = el(card, 'button', 'assetTile')
      button.title = item.name + ' · 点击预览' + (item.revision && !item.main ? '，拖动至时间线' : '')
      button.setAttribute('aria-label', item.name + ' 素材预览')
      if (item.revision) {
        const img = el(button, 'img', '')
        img.src = poster(item)
        img.draggable = false
        img.loading = 'lazy'
        el(button, 'span', 'timeTag', item.duration ? clock(item.duration).slice(0, 5) : '图片')
      }
      const tag = item.main
        ? '主片'
        : item.origin === 'take'
          ? '选段'
          : item.origin === 'generated'
            ? '代码'
            : item.kind === 'audio'
              ? '音频'
              : item.kind === 'image'
                ? '图片'
                : '视频'
      el(button, 'span', 'assetType', tag + (item.revision > 1 ? ' v' + item.revision : ''))
      if (item.status !== 'ready') {
        const text =
          { uploading: '导入中', processing: '读取中', generating: '生成中', failed: '生成失败' }[
            item.status
          ] || '准备中'
        const state = el(
          button,
          'span',
          'jobTag ' + item.status,
          text + (item.progress > 0 && item.progress < 100 ? ' ' + Math.round(item.progress) + '%' : '')
        )
        state.title = item.message || text
        const progress = el(state, 'i')
        progress.style.width = (item.progress || 0) + '%'
        if (!item.progress) progress.className = 'indeterminate'
      }
      el(card, 'div', 'mediaName', item.name).title = item.name
      button.onclick = () => {
        choose({ asset: item.id })
        onSelect(item)
        if (item.revision) view(item)
        else toast(item.message || '素材还在生成，完成后会自动显示')
      }
      if (item.revision && !item.main) {
        onDrag(button, item)
        const plus = el(card, 'button', 'insertMedia', '+')
        plus.title = '加入播放头所在位置'
        plus.setAttribute('aria-label', plus.title + ' ' + item.name)
        plus.onclick = () => {
          hide()
          onAdd(item)
        }
      }
    }
    highlight()
  }
  function receive(type, e) {
    if (type === 'selection') {
      get().selection = e
      highlight()
      return
    }
    const items = (get().assets ??= [])
    const old = items.find((it) => it.id === e.id)
    const changed = e.revision && e.revision !== old?.revision
    if (old) items[items.indexOf(old)] = e
    else items.push(e)
    draw()
    if (changed) {
      if (active === e.id) view(e)
      update(e)
    }
  }
  async function upload(list) {
    const id = get().id
    if (!id) return toast('请先新建剪辑')
    const files = [...list].filter((f) => f.size && f.name !== '.DS_Store')
    let done = 0,
      failures = []
    for (const file of files) {
      try {
        const r = await fetch(q('drop', id) + '&name=' + encodeURIComponent(file.name), {
          method: 'POST',
          headers: { 'X-Cocut': '1' },
          body: file,
        })
        const data = await r.json()
        if (!r.ok) throw Error(data.error)
        done++
      } catch (e) {
        failures.push(file.name + ' · ' + e.message)
      }
    }
    if (id === get().id) {
      const current = await api('library', null, id)
      get().assets = current.assets
      draw()
      toast([done ? '已导入 ' + done + ' 项本地素材' : '', failures[0]].filter(Boolean).join(' · '))
    }
  }
  $('exitAsset').onclick = hide
  $('drop').onclick = $('addMedia').onclick = () => $('files').click()
  $('files').onchange = (e) => {
    upload(e.target.files).catch((e) => toast(e.message))
    e.target.value = ''
  }
  const external = (e) => [...e.dataTransfer.types].includes('Files')
  document.addEventListener('dragover', (e) => {
    if (!external(e)) return
    e.preventDefault()
    left.classList.toggle('dropping', left.contains(e.target))
    e.dataTransfer.dropEffect = left.contains(e.target) ? 'copy' : 'none'
  })
  document.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget || !left.contains(e.relatedTarget)) left.classList.remove('dropping')
  })
  document.addEventListener('drop', (e) => {
    left.classList.remove('dropping')
    if (!external(e)) return
    e.preventDefault()
    if (left.contains(e.target)) upload(e.dataTransfer.files).catch((e) => toast(e.message))
    else toast('把本地文件拖入左侧素材库')
  })
  return {
    draw,
    choose,
    highlight,
    hide,
    view,
    receive,
    getItem,
    poster,
    url,
    all,
    isOpen: () => !preview.hidden,
  }
}
