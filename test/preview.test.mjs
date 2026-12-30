import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { previewFile } from '../core/preview.mjs'

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mlm-inspect-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return async (name, content) => {
    const filename = path.join(dir, name)
    await fs.writeFile(filename, content)
    const s = await fs.stat(filename, { bigint: true })
    return {
      id: name,
      path: filename,
      name,
      status: 'local',
      size: Number(s.size),
      identity: s.dev + ':' + s.ino,
    }
  }
}
function safetensors(header, values) {
  const prefix = Buffer.alloc(8),
    text = Buffer.from(JSON.stringify(header))
  prefix.writeBigUInt64LE(BigInt(text.length))
  return Buffer.concat([prefix, text, values])
}

test('Safe tensor sampling uses validated sections and exact-width integer and floating point decoders', async (t) => {
  const write = await fixture(t)
  const values = Buffer.alloc(24)
  values.writeFloatLE(0.125, 0)
  values.writeFloatLE(-1, 4)
  values.writeFloatLE(NaN, 8)
  values.writeFloatLE(Infinity, 12)
  values.writeBigUInt64LE(2n ** 64n - 1n, 16)
  const file = await write(
    'model.safetensors',
    safetensors(
      {
        parameters: { dtype: 'F32', shape: [2, 2], data_offsets: [0, 16] },
        step: { dtype: 'U64', shape: [], data_offsets: [16, 24] },
      },
      values,
    ),
  )
  const result = await previewFile(file, { offset: 1, limit: 2 })
  assert.equal(result.tensorCount, 2)
  assert.deepEqual(
    result.samples.map((s) => s.value),
    [-1, 'NaN'],
  )
  assert.deepEqual(result.samples[1].coordinates, [1, 0])
  assert.equal((await previewFile(file, { search: 'ste' })).samples[0].value, '18446744073709551615')
  await assert.rejects(previewFile(file, { tensor: 'missing' }), /Unknown tensor/)
  await assert.rejects(previewFile(file, { offset: -1 }), /Invalid/)
  await assert.rejects(previewFile(file, { offset: 5 }), /exceeds/)
})
test('Safetensors metadata rejects out-of-bounds, mismatched dimensions, overlap and changed identities', async (t) => {
  const write = await fixture(t)
  for (const item of [
    [0, 20],
    [0, 2],
    [1, 5],
  ]) {
    const file = await write(
      'bad.safetensors',
      safetensors({ x: { dtype: 'F32', shape: [1], data_offsets: item } }, Buffer.alloc(6)),
    )
    await assert.rejects(previewFile(file))
  }
  const f = await write(
    'overlap.safetensors',
    safetensors(
      {
        a: { dtype: 'F16', shape: [2], data_offsets: [0, 4] },
        b: { dtype: 'F16', shape: [1], data_offsets: [2, 4] },
      },
      Buffer.alloc(4),
    ),
  )
  await assert.rejects(previewFile(f), /overlap/)
  await assert.rejects(previewFile({ ...f, identity: 'stale' }), /changed/)
  const p = await write('arbitrary.pt', 'unsafe')
  assert.equal(await previewFile(p), undefined)
})
test('F16 and BF16 sampling preserves special values', async (t) => {
  const write = await fixture(t)
  const f = await write(
    'half.safetensors',
    safetensors(
      {
        A: { dtype: 'F16', shape: [4], data_offsets: [0, 8] },
        B: { dtype: 'BF16', shape: [2], data_offsets: [8, 12] },
      },
      Buffer.from('003c00c0007c017c803f00c0', 'hex'),
    ),
  )
  assert.deepEqual(
    (await previewFile(f)).samples.map((s) => s.value),
    [1, -2, 'Infinity', 'NaN'],
  )
  assert.deepEqual(
    (await previewFile(f, { tensor: 'B' })).samples.map((s) => s.value),
    [1, -2],
  )
})
test('CSV and TSV previews page on exact record boundaries with embedded newlines, quotes and UTF-8', async (t) => {
  const write = await fixture(t)
  const f = await write('sample.csv', '\uFEFFepoch,note\r\n1,"first\nrow"\n2,"résult, ""quoted"""\n3,final')
  const a = await previewFile(f, { limit: 2 })
  assert.deepEqual(a.headers, ['epoch', 'note'])
  assert.deepEqual(a.rows, [
    ['1', 'first\nrow'],
    ['2', 'résult, "quoted"'],
  ])
  const b = await previewFile(f, { offset: a.next, limit: 2 })
  assert.deepEqual(b.rows, [['3', 'final']])
  assert.equal(b.next, null)
  const tsv = await write('results.tsv', 'x\ty\n0\t1\n')
  assert.deepEqual((await previewFile(tsv)).rows, [['0', '1']])
  await assert.rejects(previewFile(tsv, { offset: Infinity }), /Invalid/)
  const big = await write('wide.csv', 'column\n' + 'a'.repeat(4000))
  assert.equal((await previewFile(big)).clipped, true)
  const large = await write('many.csv', 'x\n' + '0\n'.repeat(500))
  assert.equal((await previewFile(large, { limit: 50000 })).rows.length, 100)
})
