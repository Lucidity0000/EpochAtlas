// A preview always resolves its path from the catalog. This module only reads
// tables and the documented Safetensors byte format, never Python objects.
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
const MiB = 1024 * 1024
const integer = (v, name) => {
  const n = Number(v)
  if (!Number.isSafeInteger(n) || n < 0) throw Error('Invalid ' + name)
  return n
}
async function read(fd, start, n) {
  const data = Buffer.alloc(n)
  let done = 0
  while (done < n) {
    const { bytesRead } = await fd.read(data, done, n - done, start + done)
    if (!bytesRead) throw Error('File changed during preview')
    done += bytesRead
  }
  return data
}
function float16(bits) {
  const sign = bits & 0x8000 ? -1 : 1
  const exponent = (bits >>> 10) & 31,
    fraction = bits & 1023
  if (!exponent) return sign * fraction * 2 ** -24
  if (exponent === 31) return fraction ? NaN : sign * Infinity
  return sign * (1 + fraction / 1024) * 2 ** (exponent - 15)
}
function bfloat16(bits) {
  const buffer = Buffer.alloc(4)
  buffer.writeUInt16LE(bits, 2)
  return buffer.readFloatLE()
}
const types = new Map([
  ['F64', [8, (b, i) => b.readDoubleLE(i)]],
  ['F32', [4, (b, i) => b.readFloatLE(i)]],
  ['F16', [2, (b, i) => float16(b.readUInt16LE(i))]],
  ['BF16', [2, (b, i) => bfloat16(b.readUInt16LE(i))]],
  ['U8', [1, (b, i) => b.readUInt8(i)]],
  ['I8', [1, (b, i) => b.readInt8(i)]],
  ['U16', [2, (b, i) => b.readUInt16LE(i)]],
  ['I16', [2, (b, i) => b.readInt16LE(i)]],
  ['U32', [4, (b, i) => b.readUInt32LE(i)]],
  ['I32', [4, (b, i) => b.readInt32LE(i)]],
  ['U64', [8, (b, i) => b.readBigUInt64LE(i).toString()]],
  ['I64', [8, (b, i) => b.readBigInt64LE(i).toString()]],
  ['BOOL', [1, (b, i) => b.readUInt8(i) !== 0]],
])
function dimensions(index, shape) {
  const result = []
  for (let i = shape.length - 1; i >= 0; i--) {
    result.unshift(index % shape[i])
    index = Math.floor(index / shape[i])
  }
  return result
}
async function tensorPreview(fd, size, args, limit) {
  if (size < 10) throw Error('Truncated Safetensors file')
  const headerLength = Number((await read(fd, 0, 8)).readBigUInt64LE())
  if (headerLength > 8 * MiB || headerLength > size - 8 || headerLength < 2)
    throw Error('Invalid or oversized Safetensors header')
  const start = headerLength + 8
  let header
  try {
    header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await read(fd, 8, headerLength)))
  } catch {
    throw Error('Invalid Safetensors metadata')
  }
  if (!header || typeof header !== 'object' || Array.isArray(header)) throw Error('Expected a tensor index')
  const index = []
  for (const [name, entry] of Object.entries(header)) {
    if (name === '__metadata__') continue
    const { shape, dtype, data_offsets: offsets } = entry || {}
    if (
      name.length > 1024 ||
      typeof dtype !== 'string' ||
      dtype.length > 32 ||
      !Array.isArray(shape) ||
      shape.length > 64 ||
      shape.some((v) => !Number.isSafeInteger(v) || v < 0) ||
      !Array.isArray(offsets) ||
      offsets.length !== 2 ||
      !offsets.every(Number.isSafeInteger) ||
      offsets[0] < 0 ||
      offsets[1] < offsets[0] ||
      offsets[1] > size - start
    )
      throw Error('Invalid tensor metadata or offset')
    const count = shape.reduce((n, d) => n * d, 1)
    const bytes = offsets[1] - offsets[0],
      width = types.get(dtype)?.[0]
    if (!Number.isSafeInteger(count) || (width && bytes !== count * width))
      throw Error('Tensor dimensions disagree with byte length')
    index.push({ name, shape, dtype, count, bytes, start: offsets[0] })
  }
  if (!index.length) throw Error('No tensor entries')
  let end = 0
  for (const desc of index.toSorted((a, b) => a.start - b.start || a.bytes - b.bytes)) {
    if (desc.start !== end) throw Error('Tensor sections overlap or contain gaps')
    end += desc.bytes
  }
  if (end !== size - start) throw Error('Unexpected data after the tensor sections')
  const search = String(args.search || '')
    .slice(0, 160)
    .toLowerCase()
  const names = index.filter((d) => d.name.toLowerCase().includes(search))
  const selected = args.tensor != null ? index.find((d) => d.name === args.tensor) : names[0]
  if (!selected) throw Error(args.tensor != null ? 'Unknown tensor' : 'No matching tensor names')
  const offset = integer(args.offset ?? 0, 'tensor offset')
  if (offset > selected.count) throw Error('Offset exceeds this tensor')
  const type = types.get(selected.dtype)
  const count = Math.min(limit, selected.count - offset)
  const samples = []
  if (type && count) {
    const [width, decode] = type
    const data = await read(fd, start + selected.start + offset * width, count * width)
    for (let i = 0; i < count; i++) {
      const value = decode(data, i * width)
      samples.push({
        index: offset + i,
        coordinates: dimensions(offset + i, selected.shape),
        value: typeof value === 'number' && !Number.isFinite(value) ? String(value) : value,
      })
    }
  }
  const options = names.slice(0, 250).map((d) => d.name)
  if (!options.includes(selected.name)) options.unshift(selected.name)
  return {
    kind: 'tensor',
    tensor: selected.name,
    shape: selected.shape,
    dtype: selected.dtype,
    bytes: selected.bytes,
    total: selected.count,
    offset,
    limit,
    samples,
    supported: !!type,
    options,
    tensorCount: index.length,
    matches: names.length,
    search,
  }
}

const columnLimit = 96,
  cellLimit = 2048
function records(data, delimiter, limit, eof) {
  const rows = []
  let row = [],
    start = 0,
    quoted = false,
    cursor = 0,
    truncated = false,
    columns = 0
  for (let i = 0; i < data.length; i++) {
    const c = data[i]
    if (c === 34) {
      quoted = !quoted
      continue
    }
    if (quoted || (c !== delimiter && c !== 10)) continue
    if (columns < columnLimit) {
      let text = data.toString('utf8', start, Math.min(i, start + cellLimit * 4)).replace(/\r$/, '')
      if (text[0] === '"') text = text.slice(1, -1).replaceAll('""', '"')
      if (text.length > cellLimit || i - start > cellLimit * 4) {
        truncated = true
        text = text.slice(0, cellLimit) + '…'
      }
      row.push(text)
    } else truncated = true
    columns++
    start = i + 1
    if (c === 10) {
      if (row.length > 1 || row[0] !== '') rows.push(row)
      row = []
      columns = 0
      cursor = start
      if (rows.length === limit) return { rows, cursor, truncated }
    }
  }
  if (eof && quoted) throw Error('Unclosed quoted field')
  return { rows, cursor, truncated }
}
async function tablePreview(fd, size, args, limit, delimiter) {
  const offset = integer(args.offset ?? 0, 'table cursor')
  if (offset > size) throw Error('Cursor exceeds file size')
  const page = async (start, n) => {
    const count = Math.min(2 * MiB, size - start)
    const all = await read(fd, start, count)
    const eof = start + count === size
    const data = eof && all.at(-1) !== 10 ? Buffer.concat([all, Buffer.from('\n')]) : all
    const result = records(data, delimiter, n, eof)
    if (!result.cursor && count) throw Error('A table record is larger than the 2 MiB page limit')
    return result
  }
  const heading = await page(0, 1)
  const headers = heading.rows[0] || []
  if (headers.length) headers[0] = headers[0].replace(/^\uFEFF/, '')
  const start = offset || Math.min(size, heading.cursor)
  const { rows, cursor, truncated } = await page(start, limit)
  for (const row of rows) while (headers.length < row.length) headers.push('Column ' + (headers.length + 1))
  return {
    kind: 'table',
    offset,
    limit,
    headers,
    rows,
    next: start + cursor < size ? start + cursor : null,
    clipped: truncated || heading.truncated,
  }
}
export async function previewFile(file, args = {}) {
  const ext = path.extname(file.path || '').toLowerCase()
  if (!['.safetensors', '.csv', '.tsv'].includes(ext)) return
  if (file.demo || file.status !== 'local') throw Error('File unavailable')
  const limit = Math.min(100, Math.max(1, integer(args.limit ?? 32, 'sample count')))
  const before = await fs.lstat(file.path, { bigint: true })
  if (!before.isFile()) throw Error('Expected a regular file')
  const handle = await fs.open(
    file.path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  )
  try {
    const same = (s) =>
      s.isFile() &&
      s.dev === before.dev &&
      s.ino === before.ino &&
      s.size === before.size &&
      s.mtimeNs === before.mtimeNs &&
      s.ctimeNs === before.ctimeNs
    const size = Number(before.size)
    if (
      !same(await handle.stat({ bigint: true })) ||
      !Number.isSafeInteger(size) ||
      (file.identity && file.identity !== before.dev + ':' + before.ino) ||
      (file.size != null && file.size !== size) ||
      (file.mtime != null && Math.abs(file.mtime - Number(before.mtimeNs) / 1e6) > 0.01)
    )
      throw Error('File changed. Review another scan before opening it.')
    const data =
      ext === '.safetensors'
        ? await tensorPreview(handle, size, args, limit)
        : await tablePreview(handle, size, args, limit, ext === '.tsv' ? 9 : 44)
    if (!same(await handle.stat({ bigint: true })) || !same(await fs.lstat(file.path, { bigint: true })))
      throw Error('File changed during preview')
    return { ...data, fileId: file.id, name: file.name }
  } finally {
    await handle.close()
  }
}
