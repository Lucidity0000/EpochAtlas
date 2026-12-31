// Folder records become runs only in memory. No catalog mutation until review.
import path from 'node:path'
import { createHash } from 'node:crypto'
import { isRecord } from './importFormats.mjs'
import { metricHistory } from './observationFields.mjs'

export const digest = (value) => createHash('sha256').update(String(value)).digest('hex').slice(0, 16)
export const allFiles = (r) => [...r.files, ...r.checkpoints.flatMap((c) => c.files)]
export const slash = (p) => p.replaceAll('\\', '/')
const manifest =
  /^(?:mlm[-_]run|run|launch[-_]manifest|manifest|meta|metadata|wandb-metadata|run[-_]manifest)\.(?:json|ya?ml)$/i
const config =
  /^(?:config|hparams|hyperparameters|params|parameters|args|training_args|settings|adapter_config|configuration)\.(?:json|ya?ml)$/i
const shard = /^(.*?)[._-](\d{1,7})-of-(\d{1,7})(\.[^.]+)$/i
const checkpointFolder =
  /^(?:checkpoints?|checkpoint[-_=]\d+|epoch[-_=]?\d+|step[-_=]?\d+|weights|logs?|artifacts?|models?)$/i
const ident = (x) =>
  typeof x === 'string' &&
  /^[\w.-]{1,150}$/.test(x) &&
  !['constructor', 'prototype', '__proto__', '.', '..'].includes(x)
    ? x
    : undefined
const asNumber = (x) =>
  Number.isFinite(x)
    ? x
    : typeof x === 'string' && x.trim() && Number.isFinite(Number(x))
      ? Number(x)
      : undefined
function stamp(time) {
  const n = asNumber(time)
  const value = n === undefined ? Date.parse(time) : n < 1e11 ? n * 1000 : n
  if (Number.isFinite(value) && Math.abs(value) < 8.64e15) return new Date(value).toISOString()
}
function declaresRun(record) {
  const { file: f, parsed } = record
  return (
    manifest.test(f.name) ||
    f.role === 'weights' ||
    /\.index\.json$/i.test(f.name) ||
    /^events\.out\.tfevents|\.wandb$|^(?:trainer_state|adapter_config|wandb-summary|wandb-history|hparams)\./i.test(
      f.name,
    ) ||
    (f.role === 'log' &&
      (/\.(?:csv|tsv|jsonl|ndjson|json)$/i.test(f.name) || /[\\/]metrics[\\/]/.test(f.path))) ||
    parsed?.points?.length
  )
}
function folderFor(f, root) {
  let dir = path.dirname(f.path)
  if (dir !== root && /^(?:metrics|params|files)$/i.test(path.basename(dir))) dir = path.dirname(dir)
  while (dir !== root && checkpointFolder.test(path.basename(dir))) dir = path.dirname(dir)
  return dir
}
function detectSource(records, dir) {
  const names = records.map((r) => r.file.name).join('\n')
  const tags = []
  if (/adapter_(config|model)/i.test(names)) tags.push('LoRA')
  if (/trainer_state|training_args/i.test(names)) tags.push('Hugging Face Trainer')
  if (/hparams\.yaml|\.ckpt/i.test(names)) tags.push('Lightning')
  if (/results\.csv/i.test(names) && /args\.yaml|best\.pt|last\.pt/i.test(names)) tags.push('YOLO')
  if (/wandb/i.test(names)) tags.push('Weights & Biases')
  if (/meta\.yaml/i.test(names) && records.some((r) => /[\\/](?:metrics|params)[\\/]/.test(r.file.path)))
    tags.push('MLflow')
  if (/events\.out\.tfevents/.test(names)) tags.push('TensorBoard')
  if (/models--|[\\/]snapshots[\\/]/.test(dir)) tags.push('Model cache')
  if (/\.safetensors/i.test(names)) tags.push('Safetensors')
  if (/\.(pt|pth|bin)$/im.test(names)) tags.push('PyTorch')
  return tags.length ? tags : ['Folder']
}
function checkpointGroups(run, records, declared, previous, used) {
  const groups = []
  const taken = new Set()
  const byPath = new Map(records.map((r) => [r.file.path, r]))
  const available = records.filter((r) => r.file.role === 'weights')
  function group(items, missing = [], meta = {}, source) {
    const members = Array.from(new Set(items)).filter(Boolean)
    if (!members.length && !missing.length) return
    for (const r of members) taken.add(r)
    groups.push({ members, missing, meta, source })
  }
  // Resolve manifest references against the *already discovered* file set, never
  // the filesystem. Missing entries remain visible, including excluded shards.
  for (const { meta, origin } of declared) {
    if (!isRecord(meta) || !Array.isArray(meta.files)) continue
    const present = [],
      missing = []
    for (const descriptor of meta.files) {
      const name = typeof descriptor === 'string' ? descriptor : (descriptor?.path ?? descriptor?.name)
      if (typeof name !== 'string') continue
      const member = byPath.get(path.resolve(path.dirname(origin), slash(name)))
      if (!member) {
        missing.push(name)
        continue
      }
      if (
        (descriptor.sha256 && descriptor.sha256 !== member.file.sha256) ||
        (descriptor.size != null && descriptor.size !== member.file.size)
      )
        missing.push(name + ' (mismatch)')
      present.push(member)
    }
    group(present, missing, meta, origin)
  }
  for (const r of records) {
    if (!r.parsed?.members || taken.has(r)) continue
    const present = [r],
      missing = []
    for (const name of r.parsed.members) {
      const member = byPath.get(path.resolve(path.dirname(r.file.path), slash(name)))
      if (member) present.push(member)
      else missing.push(name)
    }
    group(present, missing, {}, r.file.path)
  }
  const sets = new Map()
  for (const r of available) {
    if (taken.has(r)) continue
    const match = r.file.name.match(shard)
    if (!match) {
      group([r])
      continue
    }
    const [, base, index, count, suffix] = match
    const key = path.join(path.dirname(r.file.path), base + ':' + count + suffix)
    if (!sets.has(key)) sets.set(key, { items: [], seen: new Set(), base, count, index, suffix })
    const set = sets.get(key)
    set.items.push(r)
    set.seen.add(+index)
  }
  for (const { items, seen, base, count, index, suffix } of sets.values()) {
    const missing = []
    if (+count > 10000 || !+count) missing.push('Unable to verify shard count')
    else
      for (let i = 1; i <= +count; i++)
        if (!seen.has(i))
          missing.push(base + '-' + String(i).padStart(index.length, '0') + '-of-' + count + suffix)
    group(items, missing)
  }
  const sidecars = Map.groupBy(
    records.filter((r) => ['config', 'state', 'tokenizer'].includes(r.file.role)),
    (r) => path.dirname(r.file.path),
  )
  const byDir = new Map()
  for (const g of groups) {
    const first = g.members.find((r) => r.file.role === 'weights') ?? g.members[0]
    g.dir = path.dirname(first?.file.path ?? g.source)
    byDir.set(g.dir, (byDir.get(g.dir) || 0) + 1)
  }
  run.checkpoints = groups
    .map(({ members, meta, missing, source, dir }) => {
      if (byDir.get(dir) === 1)
        for (const r of sidecars.get(dir) || []) {
          if (
            !taken.has(r) &&
            path.dirname(r.file.path) === dir &&
            ['config', 'state', 'tokenizer'].includes(r.file.role) &&
            !manifest.test(r.file.name)
          ) {
            members.push(r)
            taken.add(r)
          }
        }
      const files = members.map((r) => r.file)
      const weights = files.filter((f) => f.role === 'weights')
      const name = weights[0]?.name ?? meta.id ?? 'Missing checkpoint'
      const prev = previous?.checkpoints.find(
        (c) =>
          !used.has(c.id) &&
          (c.files.some((f) => weights.some((w) => w.id === f.id || w.path === f.path)) ||
            (meta.id && c.id === meta.id)),
      )
      const oldId = ident(meta.id)
      let id = prev?.id ?? oldId ?? 'C-' + digest(run.id + ':' + (weights[0]?.id ?? source + name))
      if (used.has(id))
        id = 'C-' + digest(id + ':' + run.id + ':' + (weights[0]?.path ?? source) + ':' + used.size)
      used.add(id)
      const trainer = members.find((r) => r.file.name === 'trainer_state.json')?.parsed?.meta
      const label = path.basename(dir) + '/' + name
      const epoch = asNumber(meta.epoch ?? trainer?.epoch ?? label.match(/epoch[-=_. ]?(\d+)/i)?.[1])
      const step = asNumber(
        meta.step ?? trainer?.global_step ?? label.match(/(?:step|checkpoint)[-=_. ]?(\d+)/i)?.[1],
      )
      if (!weights.length) missing.push('Weights')
      if (
        members.some((r) => r.file.role === 'weights' && shard.test(r.file.name)) &&
        records.some(
          (r) =>
            path.dirname(r.file.path) === dir && /\.index\.json$/i.test(r.file.name) && !r.parsed?.members,
        )
      )
        missing.push('Unverified shard index')
      if (files.some((f) => /\.index\.json$/i.test(f.name) && f.inspection === 'unknown'))
        missing.push('Unreadable shard index')
      if (weights.some((f) => f.inspection === 'unknown' || f.size === 0))
        missing.push('Unreadable or empty weights')
      const complete = !missing.length && meta.complete !== false
      const hasState = files.some((f) => /^optimizer[._-]/i.test(f.name))
      const cp = {
        id,
        files,
        missing,
        complete,
        dependencies: [],
        source: source ?? weights[0]?.path,
        epoch,
        step,
        provenance: {
          source: source ?? (trainer ? 'trainer_state.json' : name),
          confidence: source || trainer ? 'declared' : 'inferred',
        },
      }
      if (typeof meta.brief === 'string') cp.brief = meta.brief
      if (!complete) cp.inference = false
      // File extensions and sidecar assertions are not proof of a valid state.
      if (!complete || (!hasState && !weights.some((f) => /\.(?:ckpt|pt|pth)$/i.test(f.name))))
        cp.resumable = false
      if (!complete) run.ambiguities.push('Incomplete ' + name + ' · ' + missing.join(', '))
      return cp
    })
    .sort((a, b) => (a.step ?? a.epoch ?? 0) - (b.step ?? b.epoch ?? 0))
  run.files = records.filter((r) => !taken.has(r)).map((r) => r.file)
}

function normalizeStatus(status) {
  return {
    __proto__: null,
    3: 'completed',
    4: 'failed',
    5: 'canceled',
    finished: 'completed',
    succeeded: 'completed',
    completed: 'completed',
    failed: 'failed',
    interrupted: 'interrupted',
    canceled: 'canceled',
    cancelled: 'canceled',
    killed: 'canceled',
    queued: 'queued',
    running: 'running',
  }[String(status).toLowerCase()]
}

function reconstructRun(job, dir, records, old, runIds, cpIds) {
  const tags = detectSource(records, dir)
  const run = {
    root: dir,
    scanRoot: job.root,
    folderIdentity: job.folderKeys.get(dir),
    provenance: {},
    ambiguities: [],
    tags,
    dependencies: [],
    points: [],
    files: [],
    checkpoints: [],
    corrections: [],
  }
  function set(key, value, source, confidence = 'declared') {
    if (value == null || value === '') return
    run[key] = value
    run.provenance[key] = { source, confidence, value }
  }
  set('source', tags[0], dir, 'inferred')
  set(
    'location',
    records[0].file.distribution
      ? 'WSL ' + records[0].file.distribution
      : process.platform === 'win32'
        ? 'Windows'
        : 'Linux',
    dir,
    'observed',
  )
  set('name', path.basename(dir), dir, 'inferred')
  set('created', stamp(records.reduce((min, r) => Math.min(r.file.mtime, min), Infinity)), dir, 'inferred')
  const declared = []
  let original
  let configData
  const configSources = []
  for (const { file, parsed } of records) {
    if (!parsed) continue
    const { meta, points, logs } = parsed
    if (points?.length) {
      // Hard-linked logs can belong to multiple runs, each with distinct
      // source paths and checkpoint associations. Otherwise reuse the row.
      const shared = job.physical.get(file.identity ?? file.path)?.length > 1
      for (const point of points) {
        const row = shared ? { ...point } : point
        row.source = file.path
        run.points.push(row)
      }
    }
    if (logs) {
      set('logs', logs, file.path, 'observed')
      if (
        /Traceback \(most recent call last\)|\b(?:RuntimeError|OutOfMemoryError):/.test(logs) &&
        !run.status
      )
        set('status', 'failed', file.path, 'inferred')
    }
    if (parsed.config) {
      configData = { ...configData, ...parsed.config }
      configSources.push(file.path)
    }
    if (!meta) continue
    if (config.test(file.name)) {
      const values = tags.includes('Weights & Biases')
        ? Object.fromEntries(Object.entries(meta).map(([k, v]) => [k, v?.value ?? v]))
        : meta
      configData = { ...configData, ...values }
      configSources.push(file.path)
    }
    if (!manifest.test(file.name)) continue
    if (meta.schema === 1 && meta.run_id) Object.assign(run, metricHistory(meta))
    if (meta.schema === 1 && typeof meta.source === 'string' && meta.run_id)
      set('source', meta.source, file.path)
    if (Array.isArray(meta.checkpoints))
      for (const cp of meta.checkpoints) declared.push({ meta: cp, origin: file.path })
    if (meta.run_id ?? meta.id) original = ident(meta.run_id ?? meta.id) ?? original
    if (isRecord(meta.config)) {
      configData = { ...configData, ...meta.config }
      configSources.push(file.path)
    }
    if (isRecord(meta.observed)) set('observed', meta.observed, file.path)
    for (const [field, value] of Object.entries({
      ...meta,
      brief: meta.brief ?? meta.description,
      name: meta.name ?? meta.run_name,
      parent: meta.parent ?? meta.parent_run_id,
      author: meta.author ?? meta.user_id,
      experiment: meta.experiment ?? meta.experiment_id,
      revision: meta.revision ?? meta.git?.commit,
    })) {
      if (
        [
          'name',
          'brief',
          'parent',
          'relation',
          'author',
          'experiment',
          'command',
          'revision',
          'dataset',
          'split',
          'preprocessing',
          'evaluation',
          'environment',
          'error',
          'hardware',
          'protocol',
          'precision',
        ].includes(field) &&
        typeof value === 'string'
      )
        set(field, value, file.path)
      if (['seed', 'duration', 'gpuHours', 'vram'].includes(field)) set(field, asNumber(value), file.path)
    }
    set('created', stamp(meta.created ?? meta.start_time), file.path)
    set('ended', stamp(meta.ended ?? meta.end_time), file.path)
    set('status', normalizeStatus(meta.status), file.path)
  }
  if (configData) {
    set('config', configData, configSources)
    for (const [key, value] of Object.entries({
      ...configData,
      parent: configData.parent ?? configData.parent_run_id,
      baseModel: configData.base_model_name_or_path ?? configData.base_model,
    })) {
      if (
        [
          'dataset',
          'split',
          'preprocessing',
          'evaluation',
          'parent',
          'baseModel',
          'environment',
          'model_type',
        ].includes(key) &&
        !run[key] &&
        typeof value === 'string'
      )
        set(key, value, configSources)
    }
    if (run.seed == null) set('seed', asNumber(configData.seed), configSources)
  }
  if (!run.experiment)
    set('experiment', dir === job.root ? run.name : path.basename(path.dirname(dir)), dir, 'inferred')
  if (
    !run.duration &&
    run.ended &&
    run.provenance.created?.confidence === 'declared' &&
    run.ended >= run.created
  )
    set('duration', (Date.parse(run.ended) - Date.parse(run.created)) / 1000, dir, 'derived')
  const suggested = original ?? (/^R\d+$/i.test(path.basename(dir)) ? path.basename(dir) : 'R-' + digest(dir))
  let id = old?.id ?? suggested
  if (runIds.has(id)) {
    run.ambiguities.push('Run ID ' + id + ' is already used. Keeping a separate record.')
    id = 'R-' + digest(dir + id)
    while (runIds.has(id)) id += '-2'
  }
  runIds.add(id)
  if (original) run.externalId = original
  run.id = id
  if (!run.config) run.ambiguities.push('Configuration unavailable')
  const label = path
    .basename(dir)
    .match(/(?:^|[-_ ])(from|continue|resume|init|eval|parent)[-_ ]+(R\d+)(?:$|[-_ ])/i)
  if (!run.parent && label && label[2] !== id) {
    set('parent', label[2], dir, 'inferred')
    set(
      'relation',
      { resume: 'continue', continue: 'continue', init: 'initialize', eval: 'evaluate' }[
        label[1].toLowerCase()
      ] ?? 'unspecified',
      dir,
      'inferred',
    )
    run.ambiguities.push('Parent ' + label[2] + ' inferred from the folder name')
  }
  if (run.parent && !run.relation) set('relation', 'unspecified', run.provenance.parent.source, 'inferred')
  checkpointGroups(run, records, declared, old, cpIds)
  // Build each association index once, even for logs with millions of points.
  // Exact coordinates with several candidates remain unassigned.
  const steps = Map.groupBy(
    run.checkpoints.filter((c) => c.step != null),
    (c) => c.step,
  )
  const epochs = Map.groupBy(
    run.checkpoints.filter((c) => c.epoch != null),
    (c) => c.epoch,
  )
  const references = new Map()
  for (const cp of run.checkpoints) {
    const names = new Set([cp.id, ...cp.files.flatMap((f) => [f.name, slash(path.relative(dir, f.path))])])
    for (const key of names) references.set(key, references.has(key) ? null : cp.id)
  }
  for (const point of run.points) {
    if (point.checkpoint) {
      const resolved = references.get(slash(point.checkpoint))
      if (resolved) point.checkpoint = resolved
      continue
    }
    const matches = point.step != null ? steps.get(point.step) : epochs.get(point.epoch)
    if (matches?.length === 1) {
      const cp = matches[0]
      if (point.epoch == null || cp.epoch == null || cp.epoch === point.epoch) point.checkpoint = cp.id
    }
  }
  run.points.sort((a, b) =>
    a.step != null && b.step != null
      ? a.step - b.step
      : a.epoch != null && b.epoch != null
        ? a.epoch - b.epoch
        : 0,
  )
  return run
}

export function reconstruct(job, project) {
  const folders = new Map()
  for (const r of job.records) if (declaresRun(r)) folders.set(folderFor(r.file, job.root), [])
  for (const r of job.records) {
    let dir = path.dirname(r.file.path)
    while (dir !== job.root && !folders.has(dir)) dir = path.dirname(dir)
    folders.get(dir)?.push(r)
  }
  const previous = new Map()
  for (const old of project.runs.filter((r) => r.scanRoot)) {
    for (const f of allFiles(old)) previous.set(f.id, old)
  }
  const used = new Set()
  const matches = []
  for (const [dir, records] of [...folders].sort(([a], [b]) => a.localeCompare(b))) {
    if (!records.length) continue
    const declaredId = records
      .filter((r) => manifest.test(r.file.name))
      .map((r) => ident(r.parsed?.meta?.run_id ?? r.parsed?.meta?.id))
      .find(Boolean)
    const candidates = project.runs.filter(
      (r) => r.scanRoot && (!declaredId || !r.externalId || r.externalId === declaredId),
    )
    const old =
      candidates.find(
        (r) => r.root === dir || (r.folderIdentity && r.folderIdentity === job.folderKeys.get(dir)),
      ) ??
      records
        .map((r) => previous.get(r.file.id))
        .find((r) => r && candidates.includes(r) && !folders.has(r.root))
    const match = old && !used.has(old.id) ? old : undefined
    if (match) used.add(match.id)
    matches.push({ dir, records, match })
  }
  const rest = project.runs.filter((r) => !used.has(r.id))
  const ids = new Set(rest.map((r) => r.id))
  const cpIds = new Set(rest.flatMap((r) => r.checkpoints.map((c) => c.id)))
  const runs = matches
    .sort((a, b) => Number(!!b.match) - Number(!!a.match))
    .map(({ dir, records, match }) => reconstructRun(job, dir, records, match, ids, cpIds))
  for (const run of runs) {
    if (!run.baseModel) continue
    const ref = slash(run.baseModel)
    const base = path.resolve(run.root, ref)
    const candidates = []
    for (const r of [...runs, ...rest]) {
      if (r === run) continue
      for (const cp of r.checkpoints)
        if (
          r.id === ref ||
          r.root === base ||
          r.root?.endsWith('models--' + ref.replaceAll('/', '--')) ||
          cp.id === ref ||
          cp.files.some((f) => f.path === base)
        )
          candidates.push(cp.id)
    }
    if (candidates.length === 1) {
      run.dependencies = candidates
      for (const cp of run.checkpoints) cp.dependencies = candidates
    } else {
      run.missingDependencies = [ref]
      run.ambiguities.push((candidates.length ? 'Ambiguous' : 'Unavailable') + ' base model ' + ref)
      for (const cp of run.checkpoints) {
        cp.missingDependencies = [ref]
        cp.inference = false
        cp.resumable = false
      }
    }
  }
  return runs
}
