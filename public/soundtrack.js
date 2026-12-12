// Original stereo underscore and short, event-locked Foley sounds. Synthesis
// makes every export reproducible, with no network, sample pack or licence key.
const TAU = Math.PI * 2,
  R = 48000
export function scoreBytes(
  duration,
  events = [],
  { music = true, bpm = 96, seed = 1984, style = 'talk', gain = 1 } = {}
) {
  if (duration <= 0 || duration > 1200) throw Error('Music and motion support excerpts up to 20 minutes')
  const frames = Math.ceil(duration * R)
  const out = new Uint8Array(44 + frames * 4)
  const data = new Int16Array(out.buffer, out.byteOffset + 44, frames * 2)
  let state = seed
  const noise = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2147483648 - 1
  }
  function play(at, length, gain, pan, fn) {
    let start = Math.round(at * R),
      limit = Math.min(frames - start, Math.round(R * length))
    const left = (1 - pan) * gain * 24000,
      right = (1 + pan) * gain * 24000
    for (let i = Math.max(0, -start); i < limit; i++) {
      const v = fn(i / R, i / limit),
        k = (i + start) * 2
      data[k] = Math.max(-32766, Math.min(32766, data[k] + left * v))
      data[k + 1] = Math.max(-32766, Math.min(32766, data[k + 1] + right * v))
    }
  }
  const freq = (note) => 440 * 2 ** ((note - 69) / 12)
  if (music) {
    const beat = 60 / bpm,
      bar = beat * 4,
      flow = style === 'scenic'
    const chords = flow
      ? [
          [50, 57, 61, 66, 69],
          [47, 54, 61, 62, 66],
          [43, 50, 57, 59, 66],
          [45, 52, 59, 62, 64],
        ]
      : [
          [45, 52, 59, 60, 64],
          [41, 48, 55, 57, 64],
          [48, 55, 59, 62, 67],
          [43, 50, 57, 59, 62],
        ]
    function pluck(at, n, vol, p, d) {
      const f = TAU * freq(n)
      play(
        at,
        d,
        vol,
        p,
        (t, u) =>
          Math.min(1, t * 170) *
          (1 - u) ** 2 *
          Math.exp(-1.6 * t) *
          (0.78 * Math.sin(f * t + 1.6 * Math.exp(-13 * t) * Math.sin(f * t * 2.01)) +
            0.14 * Math.sin(f * 2.004 * t) +
            0.1 * Math.sin(f * 0.5 * t))
      )
    }
    if (style === 'soul') groove()
    function groove() {
      const harmony = [
        [45, 55, 60, 64, 71],
        [41, 57, 60, 64, 67],
        [48, 55, 59, 62, 64],
        [43, 53, 57, 62, 67],
      ]
      function ep(at, n, d, gain, pan) {
        const f = freq(n) * TAU
        play(
          at,
          d,
          gain,
          pan,
          (t, u) =>
            Math.min(1, t * 300, (1 - u) * 6) *
            Math.exp(-2.5 * t) *
            (0.71 * Math.sin(t * f + 1.5 * Math.sin(2 * f * t) * Math.exp(-12 * t)) +
              0.14 * Math.sin(t * f * 2.005) +
              0.09 * Math.sin(t * f * 3.003))
        )
      }
      function bass(at, n, d) {
        const f = freq(n) * TAU
        play(
          at,
          d,
          0.093,
          -0.03,
          (t, u) =>
            Math.min(1, t * 120, (1 - u) * 6) *
            Math.exp(-1.8 * t) *
            Math.tanh(Math.sin(t * f) + 0.4 * Math.sin(2 * t * f) + 0.13 * Math.sin(3 * t * f))
        )
      }
      for (let i = 0; i * bar < duration; i++) {
        const a = 0.4 + bar * i,
          ch = harmony[i % 4],
          full = i >= 3 && i % 12 !== 9
        for (const b of i % 2 ? [0, 0.76, 1.53, 2.55, 3.28] : [0, 1.28, 1.78, 2.52, 3.54]) {
          for (let k = 1; k < 5; k++) {
            const time = a + b * beat + 0.011 * (k - 1),
              note = ch[k] + (k === 4 && i % 2 ? -12 : 0)
            ep(time, note, beat * (b === 0 ? 1.1 : 0.66), b === 0 ? 0.041 : 0.025, (k - 2.5) * 0.2)
            if (b === 0) ep(time + 0.28 * beat, note, 0.28, 0.006, -0.32)
          }
        }
        if (i < 3 || i % 4 === 3)
          for (const [j, jj] of [2, 4, 3].entries())
            pluck(a + (2.25 + j * 0.36) * beat, ch[jj] + 12, 0.024, 0.27, 0.5)
        if (full) {
          for (const [b, delta, d] of [
            [0, -12, 0.85],
            [1.27, 0, 0.4],
            [1.79, -5, 0.42],
            [2.52, -12, 0.7],
            [3.56, -2, 0.35],
          ])
            bass(a + b * beat, ch[0] + delta, beat * d)
          for (const b of [0, 1.78, 2.54])
            play(
              a + b * beat,
              0.27,
              0.153,
              0,
              (t, u) => Math.sin(TAU * (54 * t + 2.3 * (1 - Math.exp(-60 * t)))) * Math.exp(-16 * t)
            )
          for (const b of [1, 3]) {
            play(
              a + b * beat,
              0.21,
              0.046,
              -0.12,
              (t, u) => (Math.sin(TAU * 183 * t) * 0.8 + noise() * 0.66) * Math.exp(-30 * t)
            )
            for (let k = 0; k < 3; k++)
              play(a + b * beat + k * 0.008, 0.12, 0.036, 0.21, (t, u) => noise() * Math.exp(-42 * t))
          }
        }
        if (i >= 1)
          for (let k = 0; k < 8; k++) {
            let last = 0
            play(
              a + beat * (k / 2 + (k % 2 ? 0.025 : 0)),
              0.095,
              k % 2 ? 0.023 : 0.011,
              ((k % 4) - 2) * 0.18,
              (t, u) => {
                const n = noise(),
                  v = (n - last) * 0.75
                last = n
                return v * Math.exp(-58 * t)
              }
            )
          }
      }
    }
    if (style !== 'soul')
      for (let i = 0; i * bar < duration; i++) {
        const a = i * bar,
          ch = chords[i % 4]
        ch.forEach((note, j) => {
          const f = TAU * freq(note)
          play(
            a + j * 0.028,
            bar + 0.34,
            flow ? 0.032 : 0.012,
            (j - 2) * 0.14,
            (t, u) =>
              Math.min(1, t * 4.5, (1 - u) * 4) * (0.52 * Math.sin(f * t) + 0.48 * Math.sin(f * 1.002 * t))
          )
        })
        const melody = flow
          ? [
              [1, -1, 2, 3, -1, 4, -1, 2],
              [1, 2, -1, 4, -1, -1, 3, -1],
              [3, -1, 4, -1, 2, 1, -1, -1],
              [2, 1, -1, -1, 3, -1, 2, -1],
            ][i % 4]
          : [1, -1, 3, 4, -1, 2, 3, -1]
        if (flow) {
          const f = TAU * freq(ch[0] - 12)
          play(
            a,
            bar + 0.6,
            0.044,
            -0.04,
            (t, u) => Math.min(1, t * 2, (1 - u) * 4) * Math.exp(-0.56 * t) * Math.sin(f * t)
          )
          // A quieter, longer answer leaves room for location sound.
          if (i % 2 === 1) {
            const key = TAU * freq(ch[2] + 12)
            play(
              a + beat * 1.5,
              beat * 2.75,
              0.025,
              0.24,
              (t, u) =>
                Math.sin(Math.PI * u) ** 2 *
                (Math.sin(key * t + 0.06 * Math.sin(t * 27)) + 0.22 * Math.sin(key * 2 * t))
            )
          }
        }
        melody.forEach((j, k) => {
          if (j === -1 || (i % 3 === 2 && k % 2)) return
          const at = a + (beat * k) / 2 + (k % 2 ? 0.024 : 0)
          pluck(
            at,
            ch[j] + (flow ? 12 : k === 3 && i % 4 === 1 ? 12 : 0),
            flow ? 0.058 : 0.024,
            k % 2 ? 0.24 : -0.24,
            beat * 2.4
          )
          if (flow || i % 2)
            pluck(
              at + 0.75 * beat,
              ch[j] + (flow ? 12 : 0),
              flow ? 0.01 : 0.005,
              k % 2 ? -0.4 : 0.4,
              beat * 1.5
            )
        })
        for (let k = 0; k < 4; k++) {
          const at = a + beat * k
          if (!flow && k % 2 === 0)
            play(
              at,
              0.25,
              0.051,
              0,
              (t, u) => Math.sin(TAU * (55 * t + 1.55 * (1 - Math.exp(-42 * t)))) * Math.exp(-19 * t)
            )
          if (!flow && k % 2 === 1) {
            let last = 0
            play(at, 0.08, 0.016, 0.12, (t, u) => {
              const n = noise()
              const v = (n - last) * 0.55
              last = n
              return v * Math.exp(-56 * t)
            })
          }
          if (!flow || i > 1)
            play(at + beat * 0.53, 0.04, flow ? 0.007 : 0.009, -0.18, (t, u) => noise() * (1 - u) ** 5)
        }
      }
  }
  for (const [i, event] of events.entries()) {
    const { time: at, type = 'tap', gain = 1 } = event,
      p = event.pan ?? ((i % 5) - 2) * 0.07
    if (type === 'sweep') {
      let lo = 0,
        hi = 0
      play(at - 0.23, 0.39, 0.042 * gain, p, (t, u) => {
        const n = noise()
        lo += 0.035 * (n - lo)
        hi += (0.13 + 0.42 * u) * (n - hi)
        return (
          (hi - lo) * Math.sin(Math.PI * u) ** 3 +
          0.32 * Math.sin(TAU * (150 * t + 450 * t * t)) * Math.sin(Math.PI * u) ** 5
        )
      })
    } else if (type === 'stamp') {
      play(
        at,
        0.34,
        0.18 * gain,
        p,
        (t, u) =>
          Math.exp(-15 * t) *
          (0.65 * Math.sin(TAU * (58 * t + 2.7 * (1 - Math.exp(-29 * t)))) +
            0.22 * noise() * Math.exp(-24 * t))
      )
      play(at + 0.035, 0.11, 0.04 * gain, -p, (t, u) => Math.exp(-44 * t) * noise())
    } else if (type === 'chime') {
      const f = freq(event.note || 76)
      for (const [step, amp] of [
        [0, 1],
        [7, 0.55],
        [12, 0.25],
      ])
        play(
          at + step * 0.014,
          0.86,
          0.062 * gain * amp,
          p,
          (t, u) =>
            Math.min(1, t * 110) * Math.exp(-6 * t) * (1 - u) * Math.sin(TAU * f * 2 ** (step / 12) * t)
        )
    } else {
      const f = type === 'key' ? 1170 : 670
      play(
        at,
        0.076,
        0.094 * gain,
        p,
        (t, u) => Math.exp(-71 * t) * (0.58 * Math.sin(TAU * f * t) + noise() * 0.4)
      )
      play(
        at + 0.025,
        0.05,
        0.031 * gain,
        p,
        (t, u) => Math.exp(-75 * t) * (0.44 * Math.sin(TAU * f * 0.64 * t) + noise() * 0.56)
      )
    }
  }
  for (let i = 0; i < frames; i++) {
    const env = Math.min(1, i / (0.022 * R), (frames - i) / (0.58 * R))
    for (let ch = 0; ch < 2; ch++)
      data[i * 2 + ch] = Math.max(-30000, Math.min(30000, data[i * 2 + ch] * env * gain))
  }
  const header = new DataView(out.buffer)
  const text = (word, start) => out.set(new TextEncoder().encode(word), start)
  text('RIFF', 0)
  header.setUint32(4, out.length - 8, true)
  text('WAVEfmt ', 8)
  header.setUint32(16, 16, true)
  header.setUint16(20, 1, true)
  header.setUint16(22, 2, true)
  header.setUint32(24, R, true)
  header.setUint32(28, R * 4, true)
  header.setUint16(32, 4, true)
  header.setUint16(34, 16, true)
  text('data', 36)
  header.setUint32(40, frames * 4, true)
  return out
}
export const bedOptions = (music, ambient = false) => ({
  music: music !== 'off',
  style: music,
  bpm: music === 'scenic' ? 84 : 96,
  gain: ambient ? (music === 'scenic' ? 3.12 : 2.1) : 1,
})
