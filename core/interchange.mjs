// TensorFlow Event protobuf fields inside CRC32C-protected TFRecord frames.
const utf8 = new TextEncoder()
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = value & 1 ? (value >>> 1) ^ 0x82f63b78 : value >>> 1
  return value
})
export function crc32cMasked(bytes) {
  let crc = 0xffffffff
  for (const b of bytes) crc = crcTable[(crc ^ b) & 255] ^ (crc >>> 8)
  crc = ~crc
  return (((crc >>> 15) | (crc << 17)) + 0xa282ead8) >>> 0
}
function join(parts) {
  const out = new Uint8Array(parts.reduce((n, a) => n + a.length, 0))
  let i = 0
  for (const a of parts) {
    out.set(a, i)
    i += a.length
  }
  return out
}
function number(n, method, bytes) {
  const data = new Uint8Array(bytes)
  new DataView(data.buffer)[method](0, n, true)
  return data
}
function varint(n) {
  const out = []
  while (n >= 128) {
    out.push((n & 127) | 128)
    n = Math.floor(n / 128)
  }
  out.push(n)
  return out
}
const bytes = (tag, data) => join([[tag, ...varint(data.length)], data])
function frame(payload) {
  const length = number(BigInt(payload.length), 'setBigUint64', 8)
  const check = (data) => number(crc32cMasked(data), 'setUint32', 4)
  return join([length, check(length), payload, check(payload)])
}
export function tensorBoardExport(r, at = Date.now()) {
  const time = (t) => join([[9], number(t / 1000, 'setFloat64', 8)])
  const events = [frame(join([time(at), bytes(26, utf8.encode('brain.Event:2'))]))]
  for (const [index, pt] of r.points.entries()) {
    if (pt.stale) continue
    const fields = []
    for (const [key, value] of Object.entries(pt.values)) {
      if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value))) continue
      const scalar = join([bytes(10, utf8.encode(key)), [21], number(value, 'setFloat32', 4)])
      fields.push(bytes(10, scalar))
    }
    if (!fields.length) continue
    const step = [pt.step, pt.epoch, index].find((n) => Number.isSafeInteger(n) && n >= 0)
    const timestamp = Date.parse(pt.time)
    events.push(
      frame(
        join([
          time(Number.isFinite(timestamp) ? timestamp : at),
          [16, ...varint(step)],
          bytes(42, join(fields)),
        ]),
      ),
    )
  }
  if (events.length === 1) throw Error('No finite scalar measurements to export')
  return join(events)
}
