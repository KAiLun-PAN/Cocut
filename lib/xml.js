// Legacy Final Cut XML. Each track references one file on the source frame grid.
import { basename } from 'node:path'
import { pathToFileURL } from 'node:url'
const esc = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
export function timelineXML(path, meta, edit) {
  const n = Math.round(meta.fps),
    ntsc = Math.abs((n * 1000) / 1001 - meta.fps) < 0.0001
  const rate = '<rate><timebase>' + n + '</timebase><ntsc>' + (ntsc ? 'TRUE' : 'FALSE') + '</ntsc></rate>'
  const format =
    '<samplecharacteristics>' +
    rate +
    '<width>' +
    meta.width +
    '</width><height>' +
    meta.height +
    '</height><pixelaspectratio>square</pixelaspectratio><fielddominance>none</fielddominance></samplecharacteristics>'
  const fileName = '<name>' + esc(basename(path)) + '</name>',
    duration = '<duration>' + Math.round(meta.fps * meta.duration) + '</duration>'
  const file =
    '<file id="src1">' +
    fileName +
    '<pathurl>' +
    esc(pathToFileURL(path).href) +
    '</pathurl>' +
    rate +
    duration +
    '<media><video>' +
    format +
    '</video>' +
    (meta.audio ? '<audio><channelcount>' + (meta.channels || 2) + '</channelcount></audio>' : '') +
    '</media></file>'
  const types = meta.audio ? ['video', 'audio'] : ['video']
  const tracks = types
    .map((kind) => {
      const clips = edit.spans
        .map(({ from, to, at }, i) => {
          const link = types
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
          return (
            '<clipitem id="' +
            kind +
            i +
            '">' +
            fileName +
            duration +
            rate +
            '<start>' +
            at +
            '</start><end>' +
            (at + to - from) +
            '</end><in>' +
            from +
            '</in><out>' +
            to +
            '</out>' +
            (i === 0 && kind === 'video' ? file : '<file id="src1"/>') +
            '<sourcetrack><mediatype>' +
            kind +
            '</mediatype><trackindex>1</trackindex></sourcetrack>' +
            link +
            '</clipitem>'
          )
        })
        .join('\n')
      return (
        '<' +
        kind +
        '>' +
        (kind === 'video' ? '<format>' + format + '</format>' : '') +
        '<track>' +
        clips +
        '</track></' +
        kind +
        '>'
      )
    })
    .join('\n')
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n<xmeml version="5"><sequence id="sequence1"><name>Cocut</name><duration>' +
    edit.frames +
    '</duration>' +
    rate +
    '<media>' +
    tracks +
    '</media></sequence></xmeml>\n'
  )
}
