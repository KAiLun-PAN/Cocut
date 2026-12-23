// Frontmost first. The legacy compositor paints the scene before the subtitle.
export const defaultTrackOrder = Object.freeze([
  'sub',
  'title',
  'v3',
  'v2',
  'v1',
  'a2',
  'a3',
  'score',
  'camera',
  'sfx',
])

function validate(order) {
  if (
    !Array.isArray(order) ||
    !order.length ||
    new Set(order).size !== order.length ||
    !order.every((id) => defaultTrackOrder.includes(id))
  )
    throw Error('轨道顺序无效')
}

export function trackOrder(order = defaultTrackOrder) {
  validate(order)
  if (order.length !== defaultTrackOrder.length) throw Error('缺少轨道顺序')
  return order.slice()
}

// Refill only occupied slots. An absent or temporarily empty track keeps its
// position when footage is later restored, added or moved to that track.
export function reorderTracks(currentOrder, visibleOrder) {
  validate(visibleOrder)
  const visible = new Set(visibleOrder)
  let next = 0
  return trackOrder(currentOrder).map((id) => (visible.has(id) ? visibleOrder[next++] : id))
}
