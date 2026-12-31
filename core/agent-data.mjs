import { scrub } from './recorder.mjs'

// Apply the same boundary to historical imports, manual corrections, and
// fresh recordings. Leave the researcher's original records untouched.
const hidden =
  /password|passwd|secret|authorization|cookie|credentials?|private|api[_-]?key|access[_-]?key|(?:access|refresh|auth|bearer|session|id|github|hf)[_-]?token|(?:^|[_-])token$|prompt|transcript|(?:^|[_-])(?:samples?|predictions?)(?:$|[_-](?:ids?|text|data)$)/i
const local = new Set(['argv', 'command', 'logs', 'stdout', 'stderr', 'console', 'excerpt', 'receipts'])
const redacted = '[redacted]'

export function agentData(value) {
  if (typeof value === 'string') return scrub(value)
  if (Array.isArray(value)) return value.map(agentData)
  if (value === null || typeof value !== 'object') return value
  const result = {}
  for (const [key, entry] of Object.entries(value)) {
    if (local.has(key) || key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    // Config citations store their setting name next to the value.
    if (key === 'private' && typeof entry === 'boolean') result[key] = entry
    else if (
      key === 'values' &&
      entry &&
      typeof entry === 'object' &&
      Object.values(entry).every(
        (v) => v == null || typeof v === 'number' || ['NaN', 'Infinity', '-Infinity'].includes(v),
      )
    )
      result[key] = entry
    else if (hidden.test(key) || (key === 'value' && value.kind === 'config' && hidden.test(value.field)))
      result[key] = redacted
    else result[key] = agentData(entry)
  }
  return result
}

// Remove protected fields before matching. Redacting only the response
// would let queries for the private value reveal which run contained it.
export function prepareAgentSearch(p) {
  if (p.notes.some((n) => n.private && (n.id === p.featured || n.text === p.brief))) {
    p.brief = ''
    p.next = ''
  }
  p.notes = p.notes.filter((n) => !n.private).map(agentData)
  for (const run of p.runs) {
    for (const field of ['config', 'observed', 'corrections', 'error', 'brief', 'environment', 'hypothesis'])
      if (Object.hasOwn(run, field)) run[field] = agentData(run[field])
  }
}
