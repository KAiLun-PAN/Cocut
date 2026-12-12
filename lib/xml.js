// Legacy FCP XML v5. The transfer preserves cut timing and source references.
// Modern FCPXML, caption styling and effect translation are separate concerns.
import { basename } from 'node:path'
import { pathToFileURL } from 'node:url'

const esc = (value) =>
  String(value)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')

export function timelineXML(path, meta, edit, library) {
  const n = Math.round(meta.fps),
    ntsc = Math.abs((n * 1000) / 1001 - meta.fps) < 0.0001
  const rate = '<rate><timebase>' + n + '</timebase><ntsc>' + (ntsc ? 'TRUE' : 'FALSE') + '</ntsc></rate>'
  const format = (w, h) =>
    '<samplecharacteristics>' +
    rate +
    '<width>' +
    w +
    '</width><height>' +
    h +
    '</height><pixelaspectratio>square</pixelaspectratio><fielddominance>none</fielddominance></samplecharacteristics>'
  const seen = new Map()
  function clip(kind, id, source, start, from, frames, links = '') {
    const fileName = '<name>' + esc(source.name || basename(source.path)) + '</name>'
    const still = source.kind === 'image'
    const duration =
      '<duration>' +
      (still ? Math.max(edit.frames, from + frames) : Math.round(source.duration * meta.fps)) +
      '</duration>'
    let src
    if (seen.has(source.path)) {
      src = '<file id="' + seen.get(source.path) + '"/>'
    } else {
      const fileId = 'src' + (seen.size + 1)
      seen.set(source.path, fileId)
      const video = source.width
        ? '<video>' +
          format(source.width, source.height) +
          (still ? '<stillframe>TRUE</stillframe>' : '') +
          '</video>'
        : ''
      const audio = source.audio
        ? '<audio><channelcount>' + (source.channels || 2) + '</channelcount></audio>'
        : ''
      src =
        '<file id="' +
        fileId +
        '">' +
        fileName +
        '<pathurl>' +
        esc(pathToFileURL(source.path).href) +
        '</pathurl>' +
        rate +
        duration +
        '<media>' +
        video +
        audio +
        '</media></file>'
    }
    return (
      '<clipitem id="' +
      id +
      '">' +
      fileName +
      duration +
      rate +
      '<start>' +
      start +
      '</start><end>' +
      (start + frames) +
      '</end><in>' +
      from +
      '</in><out>' +
      (from + frames) +
      '</out>' +
      src +
      '<sourcetrack><mediatype>' +
      kind +
      '</mediatype><trackindex>1</trackindex></sourcetrack>' +
      links +
      '</clipitem>'
    )
  }
  const primaryTypes = meta.audio ? ['video', 'audio'] : ['video']
  const layers = [...(edit.layers || [])].sort((a, b) => a.at - b.at)
  function section(kind) {
    const picture = kind === 'video',
      prefix = picture ? 'v' : 'a'
    const primary = primaryTypes.includes(kind)
      ? edit.spans
          .map(({ from, to, at }, i) => {
            const links = primaryTypes
              .map(
                (t) =>
                  '<link><linkclipref>' +
                  t +
                  i +
                  '</linkclipref><mediatype>' +
                  t +
                  '</mediatype><trackindex>1</trackindex><clipindex>' +
                  (i + 1) +
                  '</clipindex></link>'
              )
              .join('')
            return clip(kind, kind + i, { ...meta, path }, at, from, to - from, links)
          })
          .join('\n')
      : ''
    const tracks = [primary]
    for (const lane of [prefix + '2', prefix + '3']) {
      tracks.push(
        layers
          .filter((c) => c.track === lane)
          .map(({ asset, revision, at, from, frames }, i) => {
            const item = library.get(asset, revision)
            return clip(kind, lane + '-' + i, { ...item, name: library.get(asset).name }, at, from, frames)
          })
          .join('\n')
      )
    }
    while (tracks.length && !tracks.at(-1)) tracks.pop()
    if (!tracks.length) return ''
    return (
      '<' +
      kind +
      '>' +
      (picture ? '<format>' + format(meta.width, meta.height) + '</format>' : '') +
      tracks.map((content) => '<track>' + content + '</track>').join('\n') +
      '</' +
      kind +
      '>'
    )
  }
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n<xmeml version="5"><sequence id="sequence1"><name>Cocut</name><duration>' +
    edit.frames +
    '</duration>' +
    rate +
    '<media>' +
    section('video') +
    '\n' +
    section('audio') +
    '</media></sequence></xmeml>\n'
  )
}
