import { scoreBytes, bedOptions } from './soundtrack.js'
// Synthesize on a separate thread so dragging and seeking stay responsive.
self.onmessage = ({ data: { duration, sounds, music, ambient } }) => {
  const pcm = scoreBytes(duration, sounds, bedOptions(music, ambient))
  self.postMessage(pcm, [pcm.buffer])
}
