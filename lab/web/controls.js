// The agent can describe a few meaningful controls for this particular clip.
// Presets and sliders reuse the same validated inputs, preview and undo path.
export function arrangeControls({ form, controls, schema, make, model, update, media, waveform, clip }) {
  const entries = Object.entries(controls)
  const named = new Map(schema?.fields?.map((field) => [field.key, field]))
  if (media?.wave && controls.gain) {
    const surface = make(form, 'div', 'mixScope')
    form.prepend(surface)
    waveform(surface, media, '#6edac6', clip)
    const wave = surface.querySelector('canvas')
    const redraw = () => wave.redraw({ ...clip, gain: controls.gain.valueAsNumber / 100 })
    controls.gain.addEventListener('input', redraw)
    redraw()
  }
  let timing, more
  for (const [key, input] of entries) {
    const spec = named.get(key)
    const label = input.parentElement
    if (['at', 'from', 'frames'].includes(key)) {
      if (!timing) {
        const group = make(form, 'details', 'timingFields')
        make(group, 'summary', '', '时间与裁剪')
        timing = make(group, 'div', 'fields')
      }
      timing.append(label)
      continue
    }
    if (input.type !== 'textarea') {
      if (named.size && !spec) {
        if (!more) {
          const group = make(form, 'details', 'timingFields')
          make(group, 'summary', '', '更多参数')
          more = make(group, 'div', 'fields')
        }
        more.append(label)
      } else if (spec) label.style.order = schema.fields.indexOf(spec)
    }
    const title = spec?.label || label.firstChild.textContent
    label.firstChild.textContent = title
    input.setAttribute('aria-label', title)
    if (input.type === 'number') {
      label.classList.add('fineControl')
      const slider = make(label, 'input')
      slider.type = 'range'
      slider.min = input.min
      slider.max = input.max
      slider.step = '0.1'
      slider.setAttribute('aria-label', title + '滑杆')
      const read = () => {
        slider.value = input.value
        const fill = (slider.valueAsNumber - Number(slider.min)) / (Number(slider.max) - Number(slider.min))
        slider.style.setProperty('--fill', fill * 100 + '%')
      }
      input.addEventListener('input', read)
      slider.oninput = () => {
        input.value = slider.value
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
      slider.onpointerdown = () => {
        clearTimeout(model.timer)
        model.drag = true
        const finish = () => {
          model.drag = null
          window.removeEventListener('pointerup', finish)
          window.removeEventListener('pointercancel', finish)
          window.removeEventListener('blur', finish)
          update()
        }
        window.addEventListener('pointerup', finish)
        window.addEventListener('pointercancel', finish)
        window.addEventListener('blur', finish)
      }
      input.syncSlider = read
      read()
    } else {
      label.classList.add('wideControl')
    }
    if (!spec?.presets?.length) continue
    label.classList.add('wideControl')
    const group = make(label, 'span', 'quickChoices')
    for (const { label: title, value } of spec.presets) {
      const b = make(group, 'button', '', title)
      b.type = 'button'
      const next = typeof value === 'number' ? String(Math.round(value * 10000) / 100) : value
      b.onclick = () => {
        input.value = next
        input.dispatchEvent(new Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
      }
      const mark = () => b.setAttribute('aria-pressed', String(input.value === next))
      input.addEventListener('change', mark)
      input.addEventListener('input', mark)
      mark()
    }
  }
}
