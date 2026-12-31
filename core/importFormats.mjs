import { crc32cMasked } from './interchange.mjs'
import { observationFields } from './observationFields.mjs'
// The importer runs only these built-in adapters. A project's code and binary
// model objects are never loaded. Text passed here is size limited by the walker.
import path from 'node:path'
import YAML from 'yaml'

export const formats = [
  [
    'PyTorch / Lightning',
    'Checkpoint names, sizes, epoch and step labels, hparams and CSV. Pickled objects are never opened as models.',
  ],
  [
    'Hugging Face Trainer',
    'trainer_state.json, log_history, checkpoint steps, weight indexes and state sidecars.',
  ],
  ['Safetensors', 'Header tensor names, shapes, dtypes, data bounds, shard sets and checksums.'],
  ['LoRA', 'Adapter configs, weights and references to base models.'],
  ['TensorBoard', 'Scalar summaries and scalar tensors from checksummed TFRecord event files.'],
  ['YOLO', 'results.csv, args.yaml and weights.'],
  ['MLflow', 'Local meta.yaml, params and metrics folders.'],
  [
    'Weights & Biases',
    'Local config.yaml, wandb-history.jsonl and summaries. Binary .wandb files remain opaque.',
  ],
  ['Model cache', 'Local model snapshots and weight files. Symbolic links are skipped.'],
  [
    'CSV / JSON / JSONL / YAML',
    'Numeric observations and metadata. Map source columns to metric keys or epoch, step and time.',
  ],
  ['EpochAtlas', 'Run sidecars, checkpoint members and evidence IDs. Exports do not contain weights.'],
].map(([name, reads]) => ({ name, reads }))

export function roleFor(file) {
  const name = path.basename(file)
  if (/[\\/]params[\\/]/i.test(file)) return 'config'
  if (/[\\/]metrics[\\/]/i.test(file)) return 'log'
  if (
    /^(?:optimizer|scheduler|rng_state|random_states|scaler|sampler|trainer_state|training_args|global_step)(?:[._-]|$)/i.test(
      name,
    )
  )
    return 'state'
  if (/tokenizer|vocab\.|merges\.txt|special_tokens_map/i.test(name)) return 'tokenizer'
  if (
    /\.(?:pt|pth|ckpt|safetensors|onnx|gguf|h5|keras|bin|tflite|weights|pkl|joblib|ptl|torchscript)$/i.test(
      name,
    )
  )
    return 'weights'
  if (/\.(?:py|r|ipynb|jl|cu|cpp|sh|bat|ps1)$/i.test(name)) return 'source'
  if (/^events\.out\.tfevents|\.(?:log|wandb)$/i.test(name) || /[\\/]metrics[\\/]/i.test(file)) return 'log'
  if (
    /\.(?:parquet|npy|npz|arrow|wav|mp3|gif|jpg|jpeg|png|mp4|webp)$/i.test(name) ||
    /prediction|samples|dataset/i.test(name)
  )
    return 'data'
  if (
    /\.(?:csv|jsonl|ndjson|tsv)$/i.test(name) ||
    /^(?:metrics|results|history|wandb-summary|scores|events|eval_results|train_results|all_results)\./i.test(
      name,
    )
  )
    return 'log'
  if (/\.(?:json|ya?ml|toml)$/i.test(name) || /[\\/]params[\\/]/i.test(file)) return 'config'
  return 'other'
}

const sensitive =
  /secret|password|passwd|(?:api|private|access)[_-]?key|authorization|credential|(?:^|[_-])token(?:$|[_-])|Token$|[_.-](?:auth|pat)$|access[_-]?token|refresh[_-]?token|cookies?/i
const dangerous = /^(?:constructor|prototype|__proto__)$/i
export function safeText(s) {
  return String(s)
    .replace(/(https?:\/\/)[^/@\s]+@/gi, '$1[redacted]@')
    .replace(/\b(?:hf_|gh[opsu]_|github_pat_|sk-|ya29\.)[\w.-]{8,}/g, '[redacted]')
    .replace(/\b(?:Bearer|Basic)\s+[\w./=+-]+/gi, '[redacted]')
    .replace(
      /((?:password|passwd|token|api[_-]?key|key[_-]?id|secret|authorization|credential|cookie|private[_-]?key)["']?\s*(?:[:=]\s*|\s+))("[^"]*"|'[^']*'|[^\s,;&]+)/gi,
      '$1[redacted]',
    )
}
function sanitize(data, depth = 0) {
  if (depth > 32) throw Error('Exceeded the supported nesting depth')
  if (Array.isArray(data)) return data.map((v) => sanitize(v, depth + 1))
  if (data && typeof data === 'object')
    return Object.fromEntries(
      Object.entries(data)
        .filter(([k]) => !sensitive.test(k) && !dangerous.test(k))
        .map(([k, v]) => [k, sanitize(v, depth + 1)]),
    )
  return typeof data === 'string' ? safeText(data) : data
}

function csv(text, delimiter) {
  const rows = []
  let header,
    fields = [],
    value = '',
    quoted = false
  for (let i = 0; i <= text.length; i++) {
    const char = text[i] ?? '\n'
    if (char === '"') {
      if (quoted && text[i + 1] === '"') {
        value += '"'
        i++
      } else quoted = !quoted
    } else if (quoted) value += char
    else if (char === delimiter || char === '\n') {
      fields.push(value.trim())
      value = ''
      if (char === '\n') {
        if (fields.some(Boolean)) {
          if (!header) header = fields
          else rows.push(Object.fromEntries(header.map((key, j) => [key, fields[j] ?? ''])))
        }
        fields = []
      }
    } else if (char !== '\r') value += char
  }
  if (quoted) throw Error('Unclosed quoted field')
  return rows
}

export const isRecord = (x) => !!x && typeof x === 'object' && !Array.isArray(x)
const finite = (x) => typeof x === 'number' && Number.isFinite(x)
function observation(value) {
  if (value === null || value === '') return null
  if (finite(value)) return value
  if (typeof value !== 'string') return
  if (/^[+-]?(?:Infinity|Inf|NaN)$/i.test(value)) return value
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) && finite(Number(value))) return Number(value)
}

export function observations(rows, mapping = {}) {
  const points = []
  for (const row of rows) {
    if (!isRecord(row)) continue
    const point = { values: {} }
    // A structured run.json row keeps identity and eligibility separately
    // from its scalar values, including when read by the streaming adapter.
    if (isRecord(row.values)) Object.assign(point, observationFields(row))
    const values = { ...row, ...(isRecord(row.values) ? row.values : row.metrics) }
    for (const [name, value] of Object.entries(values)) {
      const key = Object.hasOwn(mapping, name) ? mapping[name] : name
      if (typeof key !== 'string' || !key || key.length > 160 || dangerous.test(key) || sensitive.test(key))
        continue
      if (
        isRecord(row.values) &&
        !Object.hasOwn(row.values, name) &&
        ['stale', 'versions', 'dataset', 'split', 'evaluation'].includes(name)
      )
        continue
      if (/^(step|global_step|_step|epoch)$/i.test(key)) {
        const num = observation(value)
        if (finite(num)) point[key.toLowerCase() === 'epoch' ? 'epoch' : 'step'] = num
      } else if (/^(_?timestamp|time|elapsed|wall_time)$/i.test(key)) {
        const num = observation(value)
        if (finite(num) && num >= 1e9 && num < 8.64e15)
          point.time = new Date(num < 1e11 ? num * 1000 : num).toISOString()
        else if (finite(num)) point.elapsed = num
        else if (typeof value === 'string') point.time = value
      } else if (/^(checkpoint|checkpoint_id)$/i.test(key)) {
        if (typeof value === 'string') point.checkpoint = value
      } else if (!/^(?:id|run_id|seed|_runtime|sample_id|values|metrics)$/.test(key)) {
        const number = observation(value)
        if (number !== undefined) point.values[key] = number
      }
    }
    if (Object.keys(point.values).length) points.push(point)
  }
  return points
}

// TensorBoard stores a stream of checksummed protobufs. Only inspect the wire
// fields needed for scalars. Skip images, graphs, plugin payloads and histograms.

function* fields(bytes) {
  let offset = 0
  function take(n) {
    if (n < 0 || n + offset > bytes.length) throw Error('Truncated protobuf field')
    const value = bytes.subarray(offset, offset + n)
    offset += n
    return value
  }
  function varint() {
    let value = 0
    for (let shift = 0; shift < 70; shift += 7) {
      if (offset >= bytes.length) break
      const b = bytes[offset++]
      value += (b & 127) * 2 ** shift
      if (!(b & 128)) return value
    }
    throw Error('Invalid protobuf integer')
  }
  while (offset < bytes.length) {
    const key = varint()
    const wire = key & 7
    const data =
      wire === 0
        ? varint()
        : wire === 1
          ? take(8)
          : wire === 2
            ? take(varint())
            : wire === 5
              ? take(4)
              : undefined
    if (data === undefined) throw Error('Unsupported protobuf wire type')
    yield [key >>> 3, data]
  }
}
function scalarTensor(data) {
  const { 1: dtype, 2: shape, 4: content, 5: floats, 6: doubles } = Object.fromEntries(fields(data))
  if (shape && [...fields(shape)].some(([k]) => k === 2 || k === 3)) return
  const value = content ?? floats ?? doubles
  if (dtype === 1 && value?.length === 4) return value.readFloatLE()
  if (dtype === 2 && value?.length === 8) return value.readDoubleLE()
  if (dtype === 3 && value?.length === 4) return value.readInt32LE()
}
function tensorBoard(buffer) {
  const rows = []
  for (let i = 0; i < buffer.length;) {
    const n = Number(buffer.readBigUInt64LE(i))
    if (i + n + 16 > buffer.length) throw Error('Incomplete TensorBoard event')
    const payload = buffer.subarray(i + 12, i + 12 + n)
    if (
      crc32cMasked(buffer.subarray(i, i + 8)) !== buffer.readUInt32LE(i + 8) ||
      crc32cMasked(payload) !== buffer.readUInt32LE(i + 12 + n)
    )
      throw Error('Invalid TensorBoard checksum')
    i += n + 16
    const { 1: time, 2: step = 0, 5: summary } = Object.fromEntries(fields(payload))
    if (!summary) continue
    for (const [field, value] of fields(summary)) {
      if (field !== 1) continue
      const { 1: tag, 2: simple, 8: tensor } = Object.fromEntries(fields(value))
      const val = simple ? simple.readFloatLE() : tensor ? scalarTensor(tensor) : undefined
      if (!tag || val === undefined) continue
      rows.push({ step, time: time?.readDoubleLE(), [tag.toString()]: finite(val) ? val : String(val) })
    }
  }
  return rows
}

function safeTensors(buffer, size) {
  const n = Number(buffer.readBigUInt64LE(0))
  if (n + 8 > buffer.length) throw Error('Safetensors header incomplete or above inspection limit')
  const header = JSON.parse(buffer.subarray(8, n + 8))
  const tensors = []
  for (const [key, desc] of Object.entries(header)) {
    if (key === '__metadata__') continue
    const { shape, dtype, data_offsets: offsets } = desc
    if (
      !Array.isArray(shape) ||
      shape.some((x) => !Number.isSafeInteger(x) || x < 0) ||
      typeof dtype !== 'string' ||
      !Array.isArray(offsets) ||
      offsets.length !== 2 ||
      !offsets.every(Number.isSafeInteger) ||
      offsets[0] < 0 ||
      offsets[1] < offsets[0] ||
      offsets[1] + n + 8 > size
    )
      throw Error('Invalid Safetensors metadata or missing data')
    if (tensors.length < 500) tensors.push({ name: key, dtype, shape })
  }
  if (!tensors.length) throw Error('No tensors recorded in this header')
  return tensors
}

// For custom layouts, each rule selects an existing parser and a column map.
// No generated functions, module paths or user-supplied regular expressions.
export function parseFile(file, buffer, { mapping = {}, rules = [] } = {}, warn = () => {}) {
  const { name, path: location, size, role } = file
  try {
    if (/\.safetensors$/i.test(name)) {
      file.tensors = safeTensors(buffer, size)
      return
    }
    if (/^events\.out\.tfevents/.test(name)) return { points: observations(tensorBoard(buffer), mapping) }
    const text = buffer.toString('utf8').replace(/^\uFEFF/, '')
    if (/[\\/]metrics[\\/]/.test(location) && !path.extname(name)) {
      const rows = text
        .trim()
        .split(/\r?\n/)
        .map((line) => {
          const [time, value, step] = line.split(/\s+/)
          return { time, step, [name]: value }
        })
      return { points: observations(rows, mapping) }
    }
    if (/[\\/]params[\\/]/.test(location)) return { config: sanitize({ [name]: text.trim() }) }
    const rule = rules.find((r) => r.name === name)
    const format = rule?.format ?? path.extname(name).toLowerCase().slice(1)
    const cols = rule?.mapping ? { ...mapping, ...rule.mapping } : mapping
    let data
    switch (format) {
      case 'csv':
      case 'tsv':
        data = csv(text, format === 'tsv' ? '\t' : ',')
        break
      case 'ndjson':
      case 'jsonl':
        data = []
        for (const line of text.split(/\r?\n/)) {
          if (!line.trim()) continue
          try {
            data.push(JSON.parse(line))
          } catch {
            warn('Skipped malformed record')
          }
        }
        break
      case 'json':
        data = JSON.parse(text)
        break
      case 'yml':
      case 'yaml':
        data = YAML.parse(text, {
          schema: 'core',
          maxAliasCount: 0,
          customTags: [],
          resolveKnownTags: false,
          logLevel: 'silent',
        })
        break
      case 'log':
        return { logs: safeText(text.slice(-65536)) }
      default:
        return
    }
    data = sanitize(data)
    if (isRecord(data?.weight_map))
      return { members: [...new Set(Object.values(data.weight_map).filter((x) => typeof x === 'string'))] }
    const rows = Array.isArray(data)
      ? data
      : (data?.points ?? data?.log_history ?? data?.history ?? data?.records ?? data?.metrics ?? data)
    const metricFile =
      role === 'log' ||
      rule ||
      Array.isArray(rows) ||
      rows !== data ||
      /^(?:metrics|results|scores|eval|history)/i.test(name)
    const points = metricFile ? observations(Array.isArray(rows) ? rows : [rows], cols) : []
    if (!isRecord(data)) return { points }
    const { points: _, log_history, history, records, metrics, ...meta } = data
    return { points, meta }
  } catch (err) {
    // Do not echo parser exceptions containing a copy of the input document.
    file.inspection = 'unknown'
    warn('Unable to safely parse file. Its metadata remains in the index.')
  }
}

// Incremental adapters consume the same bytes as the hash pass. Retain a single
// bounded record (not the entire log), and only commit observations after the
// matching final stat check in the walker.
const recordCap = 8 * 1024 * 1024
function eventReader(mapping, warn) {
  const points = []
  const prefix = Buffer.alloc(12)
  let size = 0,
    offset = 0,
    frame = null,
    skip = 0,
    invalid = false
  return {
    count: () => points.length,
    write(bytes) {
      for (let i = 0; i < bytes.length && !invalid;) {
        if (skip) {
          const n = Math.min(skip, bytes.length - i)
          skip -= n
          i += n
          continue
        }
        if (!frame) {
          const n = Math.min(12 - offset, bytes.length - i)
          bytes.copy(prefix, offset, i, i + n)
          i += n
          offset += n
          if (offset < 12) break
          size = Number(prefix.readBigUInt64LE(0))
          if (!Number.isSafeInteger(size) || crc32cMasked(prefix.subarray(0, 8)) !== prefix.readUInt32LE(8)) {
            invalid = true
            warn('Invalid TensorBoard frame header. Remaining records skipped.')
            break
          }
          if (size > recordCap) {
            warn('Large TensorBoard event skipped. Other records will still be read.')
            offset = 0
            skip = size + 4
            continue
          }
          frame = Buffer.allocUnsafe(size + 16)
          prefix.copy(frame)
        }
        const n = Math.min(frame.length - offset, bytes.length - i)
        bytes.copy(frame, offset, i, i + n)
        i += n
        offset += n
        if (offset === frame.length) {
          try {
            for (const row of observations(tensorBoard(frame), mapping)) points.push(row)
          } catch {
            warn('Invalid TensorBoard event skipped')
          }
          offset = 0
          frame = null
        }
      }
    },
    finish() {
      if ((offset || skip) && !invalid) warn('Incomplete TensorBoard tail skipped')
      return { points }
    },
  }
}

function delimitedRecords(format, read, warn) {
  const quotedFormat = ['csv', 'tsv'].includes(format)
  let pending = '',
    quoted = false,
    oversize = false,
    header
  function flush() {
    const text = pending
    pending = ''
    if (oversize) {
      oversize = false
      return
    }
    if (!text.trim()) return
    try {
      if (quotedFormat) {
        if (!header) {
          header = text
          return
        }
        const [row] = csv(header + '\n' + text, format === 'tsv' ? '\t' : ',')
        if (row) read(row)
      } else if (format === 'mlflow') {
        const [time, value, step] = text.trim().split(/\s+/)
        read({ time, value, step })
      } else read(JSON.parse(text))
    } catch {
      warn('Skipped malformed record')
    }
  }
  function append(part) {
    if (oversize) return
    if (part.length + pending.length > recordCap) {
      pending = ''
      oversize = true
      warn('Oversize record skipped')
      return
    }
    pending += part
  }
  return {
    write(text) {
      let start = 0
      for (let i = 0; i < text.length; i++) {
        if (quotedFormat && text[i] === '"') quoted = !quoted
        if (text[i] === '\n' && !quoted) {
          append(text.slice(start, i))
          flush()
          start = i + 1
        }
      }
      append(text.slice(start))
    },
    finish() {
      if (quoted) warn('Unclosed CSV field skipped')
      else flush()
    },
  }
}

// Stream either a top-level array or a recognized array in a sidecar. Preserve
// bounded top-level metadata on both sides, including trainer epoch and step.
function jsonRecords(read, warn) {
  let depth = 0,
    quoted = false,
    escaped = false,
    state = 'prefix',
    root = 0,
    buffer = '',
    prefix = '',
    invalid = false
  function append(part) {
    if (invalid) return
    if (buffer.length + part.length > recordCap) {
      invalid = true
      buffer = ''
      warn('JSON sidecar or individual record exceeds the inspection limit')
    } else buffer += part
  }
  function item() {
    if (buffer.trim())
      try {
        read(JSON.parse(buffer))
      } catch {
        warn('Skipped malformed JSON record')
      }
    buffer = ''
  }
  return {
    write(text) {
      let start = 0
      for (let i = 0; i < text.length && !invalid; i++) {
        const c = text[i]
        if (quoted) {
          if (escaped) escaped = false
          else if (c === '\\') escaped = true
          else if (c === '"') quoted = false
          continue
        }
        if (c === '"') {
          quoted = true
          continue
        }
        if (c === '[' && state === 'prefix' && depth <= 1) {
          append(text.slice(start, i))
          if (!depth || /"(?:points|log_history|history|records|metrics)"\s*:\s*$/.test(buffer)) {
            state = 'records'
            prefix = buffer
            buffer = ''
            start = i + 1
            root = depth + 1
          } else {
            append('[')
            start = i + 1
          }
        } else if (state === 'records' && depth === root && (c === ',' || c === ']')) {
          append(text.slice(start, i))
          item()
          start = i + 1
          if (c === ']') state = 'suffix'
        }
        if (c === '{' || c === '[') depth++
        if (c === '}' || c === ']') depth--
      }
      append(text.slice(start))
    },
    finish() {
      if (invalid) return
      if (state !== 'suffix' || depth !== 0) {
        warn('Missing or incomplete JSON array. Complete observations retained.')
        return
      }
      if (root === 1) return
      try {
        const data = sanitize(JSON.parse(prefix + '[]' + buffer))
        const { points, log_history, history, records, metrics, ...meta } = data
        return meta
      } catch {
        warn('Invalid sidecar metadata omitted')
      }
    },
  }
}
export function streamReader(filename, { mapping = {}, rules = [] } = {}, warn = () => {}) {
  const name = path.basename(filename)
  const rule = rules.find((r) => r.name === name)
  const cols = rule?.mapping ? { ...mapping, ...rule.mapping } : mapping
  if (/^events\.out\.tfevents/.test(name)) return eventReader(cols, warn)
  const format =
    rule?.format ??
    (/[\\/]metrics[\\/]/.test(filename) && !path.extname(name)
      ? 'mlflow'
      : path.extname(name).slice(1).toLowerCase())
  if (!['csv', 'tsv', 'log', 'json', 'jsonl', 'ndjson', 'mlflow'].includes(format)) return
  const decoder = new TextDecoder()
  if (format === 'log') {
    let tail = ''
    return {
      count: () => 0,
      write: (b) => {
        tail = (tail + decoder.decode(b, { stream: true })).slice(-65536)
      },
      finish: () => ({ logs: safeText(tail + decoder.decode()) }),
    }
  }
  const points = []
  function receive(data) {
    const record = format === 'mlflow' ? { time: data.time, step: data.step, [name]: data.value } : data
    for (const point of observations([sanitize(record)], cols)) points.push(point)
  }
  const parser = format === 'json' ? jsonRecords(receive, warn) : delimitedRecords(format, receive, warn)
  return {
    count: () => points.length,
    write: (bytes) => parser.write(decoder.decode(bytes, { stream: true })),
    finish: () => {
      parser.write(decoder.decode())
      const meta = parser.finish()
      return { points, meta }
    },
  }
}
