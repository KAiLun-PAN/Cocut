import { sequence, assemble } from '../public/sequence.js'
import { timelineXML } from './xml.js'
import { writeFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { encode, inspect, inputFlags, verifyAudio } from './media.js'
import { layerGraph } from './layers.js'
import { srt } from './edit.js'

export function filters(plan, meta, burn = false) {
  const { spans, rate } = plan
  const keep = spans.map((s) => 'between(n,' + s.from + ',' + (s.to - 1) + ')').join('+')
  const graph = [
    '[0:V:0]setpts=PTS-STARTPTS,fps=' +
      rate +
      ",select='" +
      keep +
      "',setpts=N/FRAME_RATE/TB,pad=ceil(iw/2)*2:ceil(ih/2)*2" +
      (burn ? ",subtitles=burn.srt:force_style='Fontsize=20,MarginV=21,Outline=1.3,Shadow=0,Bold=1'" : '') +
      '[v]',
  ]
  if (spans.some((s, i) => i > 0 && s.from < spans[i - 1].to)) {
    // An explicit re-order or repeat cannot use chronological frame selection.
    const base =
      '[0:V:0]setpts=PTS-STARTPTS,fps=' + rate + ',pad=ceil(iw/2)*2:ceil(ih/2)*2,split=' + spans.length
    graph[0] = base + spans.map((_, i) => '[r' + i + ']').join('')
    spans.forEach(({ from, to }, i) =>
      graph.push(
        '[r' +
          i +
          ']trim=start_frame=' +
          from +
          ':end_frame=' +
          to +
          ',setpts=N/FRAME_RATE/TB[pic' +
          i +
          ']'
      )
    )
    graph.push(
      spans.map((_, i) => '[pic' + i + ']').join('') +
        'concat=n=' +
        spans.length +
        ':v=1:a=0,setpts=N/(' +
        rate +
        ')/TB[v]'
    )
  }
  if (meta.audio) {
    // Split once, trim on a 48 kHz sample grid. Fades must be local to each
    // clip. Chaining unconditional fades across the entire track mutes it.
    const adjust =
      meta.offset > 0
        ? 'adelay=' +
          Array(meta.channels || 1)
            .fill(Math.round(meta.offset * 1000))
            .join('|') +
          ','
        : meta.offset < 0
          ? 'atrim=start=' + -meta.offset + ','
          : ''
    graph.push(
      '[0:a:0]aresample=48000,' +
        adjust +
        'apad=whole_len=' +
        Math.ceil((meta.duration + 0.1) * 48000) +
        ',asplit=' +
        spans.length +
        spans.map((_, i) => '[a' + i + ']').join('')
    )
    const sample = (frame) => Math.round((frame * 48000) / meta.fps)
    spans.forEach(({ at, from, to, gain = 1 }, i) => {
      const start = sample(from),
        len = sample(at + to - from) - sample(at)
      graph.push(
        '[a' +
          i +
          ']atrim=start_sample=' +
          start +
          ':end_sample=' +
          (start + len) +
          ',asetpts=N/SR/TB,volume=' +
          gain +
          ',afade=t=in:ss=0:ns=288,afade=t=out:ss=' +
          Math.max(0, len - 384) +
          ':ns=384[p' +
          i +
          ']'
      )
    })
    graph.push(spans.map((_, i) => '[p' + i + ']').join('') + 'concat=n=' + spans.length + ':v=0:a=1[a]')
  }
  return graph.join(';\n')
}
export async function render(path, analysis, plan, dir, emit, signal, { burn = false } = {}, library) {
  const { meta } = analysis
  const ledger = sequence(plan, analysis),
    compiled = assemble(ledger)
  await writeFile(
    join(dir, 'actions.json'),
    JSON.stringify(
      {
        schema: ledger.schema,
        frames: ledger.frames,
        output: ledger.output,
        rate: ledger.rate,
        actions: ledger.actions,
      },
      null,
      2
    )
  )
  const renderPlan = { ...plan, ...compiled }
  const file = join(dir, 'cut.mp4'),
    partial = join(dir, 'rendering.mp4')
  const withSubs = plan.captions.length > 0
  const mix = layerGraph(filters(renderPlan, meta), renderPlan, meta, library, {
    burn: withSubs && burn,
    first: withSubs && !burn ? 2 : 1,
  })
  const plain = plan.captions.map((c) => ({ ...c, text: c.text.replace(/[{}<>\\]/g, '') }))
  await Promise.all([
    writeFile(join(dir, 'timeline.xml'), timelineXML(path, meta, plan, library)),
    writeFile(join(dir, 'edit.json'), JSON.stringify(plan, null, 2)),
    writeFile(join(dir, 'captions.srt'), srt(plan.captions)),
    writeFile(join(dir, 'burn.srt'), srt(plain)),
    writeFile(join(dir, 'graph.txt'), mix.graph),
  ])
  let last = -1,
    buf = ''
  const args = [
    ...inputFlags,
    '-i',
    path,
    ...(withSubs && !burn ? ['-f', 'srt', '-i', 'burn.srt'] : []),
    ...mix.args,
    '-filter_complex_script',
    'graph.txt',
    '-map',
    mix.video,
    ...(mix.audio ? ['-map', mix.audio, '-c:a', 'aac', '-b:a', '192k'] : []),
    ...(withSubs && !burn ? ['-map', '1:s:0', '-c:s', 'mov_text', '-disposition:s:0', 'default'] : []),
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '18',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    '-progress',
    'pipe:1',
    'rendering.mp4',
  ]
  emit('master', 'render', 0, '开始导出 · H.264')
  try {
    await encode(args, {
      cwd: dir,
      signal,
      data: (chunk) => {
        buf += chunk.toString()
        const lines = buf.split('\n')
        buf = lines.pop()
        for (const line of lines)
          if (line.startsWith('frame=')) {
            const frame = Number(line.split('=')[1]),
              pct = Math.min(100, Math.floor((frame / plan.frames) * 100))
            if (pct >= last + 4 || pct === 100) {
              last = pct
              emit('master', 'render', frame / meta.fps, '导出 ' + pct + '%')
            }
          }
      },
    })
    const final = await inspect(partial, signal)
    if (
      Math.abs(final.duration - plan.duration) > 1 / meta.fps + 0.002 ||
      !!final.audio !== !!mix.audio ||
      Math.abs((final.audioDuration ?? plan.duration) - plan.duration) > 0.08 ||
      (final.frames && final.frames !== plan.frames)
    )
      throw Error('Duration, frame count or audio verification failed ' + JSON.stringify(final))
    const verification = await verifyAudio(partial, final, plan, analysis.audio, signal)
    await writeFile(
      join(dir, 'verification.json'),
      JSON.stringify({ video: final, ...verification }, null, 2)
    )
    if (verification.audio)
      emit('sound', 'verify', plan.duration, '解码抽检 · ' + verification.checked + ' 段有声')
    await rename(partial, file)
    emit('master', 'verified', plan.duration, '成片验证通过 · ' + plan.frames + ' 帧')
    return final
  } finally {
    await rm(partial, { force: true })
  }
}
