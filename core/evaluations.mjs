import path from 'node:path'
import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { identifyFile, argv, digest, sanitized } from './recorder.mjs'
import { canonical, predictions } from './analytics.mjs'
import { isEvaluationMetric } from './formulas.mjs'
import { now } from './example.mjs'

const scalar = (v) => typeof v === 'string' || typeof v === 'boolean' || Number.isFinite(v)
function samples(input) {
  if (!Array.isArray(input) || !input.length) throw Error('Enter a JSON array of questions with stable IDs')
  const seen = new Set()
  return input.map(({ id, prompt, expected, slice }) => {
    if (
      !['string', 'number'].includes(typeof id) ||
      !String(id).trim() ||
      !scalar(prompt) ||
      !scalar(expected) ||
      seen.has(id)
    )
      throw Error('Each sample needs a unique id, prompt and expected value')
    seen.add(id)
    return { id, prompt, expected, ...(scalar(slice) ? { slice } : {}) }
  })
}
const vault = (ctx) => path.resolve(ctx.home, 'evaluations')
function privatePath(ctx, key, extension) {
  if (!/^[a-f0-9-]{36}$/.test(key)) throw Error('Invalid evaluation ID')
  return path.join(vault(ctx), key + extension)
}
async function privateRead(ctx, key, extension, hash) {
  const file = privatePath(ctx, key, extension)
  if (!(await fs.lstat(file)).isFile()) throw Error('Invalid evaluation file')
  const data = await fs.readFile(file)
  if (digest(data) !== hash) throw Error('Private evaluation file changed')
  return JSON.parse(data)
}
async function save(ctx, key, extension, text) {
  await fs.mkdir(vault(ctx), { recursive: true, mode: 0o700 })
  await fs.writeFile(privatePath(ctx, key, extension), text, { flag: 'wx', mode: 0o600 })
  return digest(text)
}
async function enqueue(ctx, a) {
  if (!a.confirm) throw Error('Review the command and private prompts before queuing')
  for (const field of ['name', 'dataset', 'split', 'preprocessing', 'procedure'])
    if (!a[field]?.trim()) throw Error('Enter ' + field + ' for a reproducible protocol')
  const data = samples(a.prompts),
    key = randomUUID(),
    cmd = argv(a.command)
  for (const term of ['{checkpoint}', '{prompts}', '{output}'])
    if (!cmd.some((s) => s.includes(term))) throw Error('Command must include ' + term)
  const judge = sanitized(a.judge || {})
  if (canonical(judge) !== canonical(a.judge || {})) throw Error('Remove credentials from judge settings')
  const prompts = privatePath(ctx, key, '.jsonl')
  const input = await save(
    ctx,
    key,
    '.jsonl',
    data.map(({ id, prompt }) => JSON.stringify({ id, prompt })).join('\n') + '\n',
  )
  const answers = await save(ctx, key, '.json', JSON.stringify(data))
  const j = await ctx.dispatch('queue.enqueue', {
    experiment: 'Evaluation · ' + a.name,
    name: a.name,
    relation: 'evaluate',
    parentCheckpoint: a.checkpoint,
    command: cmd.map((arg) => arg.replaceAll('{prompts}', () => prompts)),
    cwd: a.cwd,
    inputs: [{ path: prompts, sha256: input }],
    dataset: a.dataset,
    split: a.split,
    preprocessing: a.preprocessing,
    evaluation: a.procedure,
    config: { promptSet: answers, judge },
    seed: a.seed,
    repeatReason: a.repeatReason,
    gpuHours: a.gpuHours,
    bytes: a.bytes,
  })
  const version = digest(
    canonical([
      a.dataset,
      a.split,
      a.preprocessing,
      a.procedure,
      answers,
      judge,
      cmd,
      j.manifest.files.map((f) => [f.path, f.sha256]).sort(),
    ]),
  )
  return ctx.edit((p) => {
    const run = p.runs.find((r) => r.id === j.run)
    const entry = {
      id: key,
      name: a.name,
      checkpoint: a.checkpoint,
      job: j.id,
      run: j.run,
      created: now(),
      count: data.length,
      procedure: a.procedure,
      judge,
      version,
      answers,
    }
    run.evaluation = version
    ;(p.evaluations ??= []).unshift(entry)
    return entry
  })
}
async function collect(ctx, record, p) {
  if (record.result) return record
  const j = p.jobs.find((j) => j.id === record.job)
  if (j?.status !== 'completed' || j.run !== record.run || !/^[a-f0-9-]{36}$/.test(j.id))
    throw Error('Complete the evaluation job in Queue first')
  const file = path.resolve(ctx.home, 'jobs', j.id, 'output', 'predictions.jsonl')
  const root = await fs.realpath(ctx.home)
  if ((await fs.realpath(file)) !== path.join(root, 'jobs', j.id, 'output', 'predictions.jsonl'))
    throw Error('Refusing redirected predictions')
  const stat = await fs.lstat(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 50e6)
    throw Error('Provide a regular predictions.jsonl file under 50 MB')
  const expected = await privateRead(ctx, record.id, '.json', record.answers)
  const byId = new Map(expected.map((r) => [r.id, r]))
  const rows = (await fs.readFile(file, 'utf8'))
    .trim()
    .split(/\r?\n/)
    .map((line) => {
      const { id, prediction } = JSON.parse(line),
        ref = byId.get(id)
      if (!ref || !scalar(prediction)) throw Error('Unknown ID or invalid prediction')
      return { id, version: record.version, expected: ref.expected, slice: ref.slice, prediction }
    })
  predictions(rows, [])
  if (rows.length !== expected.length)
    throw Error('Missing predictions. Supply exactly one answer per sample.')
  const correct = rows.filter((r) => r.expected === r.prediction).length
  const key = randomUUID(),
    sha256 = await save(ctx, key, '.results.json', JSON.stringify(rows))
  return ctx.edit((project) => {
    const e = project.evaluations.find((v) => v.id === record.id)
    if (e.result) return e
    const r = project.runs.find((r) => r.id === e.run)
    const metric = 'prompt_exact_match'
    const prior = project.metrics.find((m) => m.key === metric)
    if (prior) {
      if (!isEvaluationMetric(project, prior))
        throw Error('The reserved metric prompt_exact_match has another definition')
      prior.source = 'Evaluation'
    } else
      project.metrics.push({
        key: metric,
        source: 'Evaluation',
        version: 1,
        name: 'Prompt exact match',
        direction: 'max',
        aggregation: 'last',
        unit: '%',
        precision: 2,
      })
    e.result = { correct, score: (100 * correct) / rows.length, created: now(), key, sha256 }
    r.points.push({
      id: randomUUID(),
      source: 'Evaluation',
      time: e.result.created,
      values: { [metric]: e.result.score },
      dataset: r.dataset,
      split: r.split,
      evaluation: e.version,
      sourceCheckpoint: e.checkpoint,
    })
    ;(r.metricVersions ??= {})[metric] = prior?.version || 1
    return e
  })
}
export async function handle(ctx, action, a) {
  if (!ctx.human) throw Error('Review private inputs in the desktop application')
  if (action === 'dataset.add') {
    if (!a.name?.trim() || !a.version?.trim()) throw Error('Enter a dataset name and revision')
    const file = await identifyFile(a.path, 'data')
    return ctx.edit((p) => {
      const list = (p.datasets ??= [])
      if (list.some((d) => d.name === a.name && d.version === a.version))
        throw Error('This revision is already registered')
      const revision = {
        id: randomUUID(),
        name: a.name,
        version: a.version,
        split: a.split,
        preprocessing: a.preprocessing,
        file,
        created: now(),
      }
      list.unshift(revision)
      return revision
    })
  }
  if (action === 'dataset.check') {
    const record = ctx.read().datasets?.find((v) => v.id === a.id)
    if (!record) throw Error('Unknown dataset')
    const file = await identifyFile(record.file.path, 'data')
    if (file.sha256 !== record.file.sha256)
      throw Error('The dataset content changed. Record a new revision before using it.')
    return { sha256: file.sha256, verified: now() }
  }
  if (action === 'evaluation.enqueue') return enqueue(ctx, a)
  const p = ctx.read(),
    record = p.evaluations?.find((v) => v.id === a.id)
  if (!record) throw Error('Unknown evaluation')
  if (action === 'evaluation.collect') return collect(ctx, record, p)
  if (action === 'evaluation.inputs') return privateRead(ctx, record.id, '.json', record.answers)
  if (action === 'evaluation.results' && record.result)
    return privateRead(ctx, record.result.key, '.results.json', record.result.sha256)
  throw Error('Collect results first')
}
