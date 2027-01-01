// OS file drags are distinct from pointer drags between the bin and tracks.
// Keep the project identity from drop time even if the user switches projects.
export function bindMediaDrop({ project, api, load, toast, reveal }) {
  const hasFiles = (e) => e.dataTransfer?.types.includes('Files')
  const reset = () => document.body.classList.remove('droppingMedia')
  document.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    document.body.classList.add('droppingMedia')
  })
  document.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget) reset()
  })
  let importing = false
  document.addEventListener('drop', (e) => {
    reset()
    if (!hasFiles(e)) return
    e.preventDefault()
    return addMediaFiles(Array.from(e.dataTransfer.files))
  })
  return addMediaFiles

  async function addMediaFiles(files) {
    if (!files.length) return
    const target = project()
    if (!target || importing) return toast('请稍后再拖入素材')
    importing = true
    let added = 0,
      error
    try {
      toast('正在导入素材…')
      for (const file of files) {
        if (project()?.id !== target.id) return
        try {
          if (!file.size || file.size > 512 * 1024 * 1024) throw Error('请拖入 512 MB 以内的非空文件')
          if (target.studio) await sendBinFile(api, target.id, file)
          else await api('upload?' + new URLSearchParams({ name: file.name, type: '' }), file)
          added++
        } catch (e) {
          error ||= e.message
        }
      }
      if (project()?.id !== target.id) return
      if (added) {
        await load()
        if (project()?.id !== target.id) return
        reveal()
        document.getElementById('assets')?.lastElementChild?.scrollIntoView({ block: 'nearest' })
      }
      toast([added && '已导入 ' + added + ' 项', error].filter(Boolean).join(' · '))
    } catch (e) {
      toast(e.message)
    } finally {
      importing = false
    }
  }
}

async function sendBinFile(api, project, file) {
  const size = 192 * 1024
  let token
  for (let at = 0; at < file.size; at += size) {
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result.split(',')[1])
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(file.slice(at, at + size))
    })
    const done = at + size >= file.size
    const r = await api('studio-upload', { project, name: file.name, at, token, data, done })
    if (!done && !r.token) throw Error('请重新导入素材')
    token = r.token
  }
}
