#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { open } from './core/catalog.mjs'
import { csv } from './core/analytics.mjs'
import { scrub } from './core/recorder.mjs'
import { serveMCP } from './core/mcp.mjs'

const help = [
  'EpochAtlas  •  local CLI',
  '',
  '  mlm context --project transformer --format markdown',
  '  mlm search "dropout" --project transformer',
  '  mlm compare R005 R006 --baseline R005 --format json',
  '  mlm compare --checkpoints R006-E75,R006-E100 --baseline R006-E75',
  '  mlm plot --runs R005,R006 --metrics val_accuracy,val_loss --x epoch --format csv',
  '  mlm drive preview --run R006 --epochs 75,100 --include weights',
  '  mlm storage plan --free 100GB --protect published,active,starred',
  '  mlm run --human --project ID --experiment trial -- python train.py',
  '  mlm run --human --detach --project ID -- python train.py',
  '  mlm scan --human /absolute/path --project ID',
  '  mlm call ACTION JSON --project ID   (use - for JSON from stdin)',
  '  mlm skill install --tool codex|claude|both --human',
  '  mlm mcp --project ID',
  '  mlm serve --port 0',
  '',
  'The default project is transformer. Use --human only for your own trusted terminal.',
  'Agent clients use project-specific permissions. See AGENTS-GUIDE.md for examples.',
].join('\n')

function parse(tokens) {
  const args = Object.create(null),
    words = []
  let command = []
  const flags = new Set([
    'human',
    'detach',
    'help',
    'freeze',
    'watch',
    'starred',
    'confirm',
    'complete',
    'resumable',
    'pinned',
  ])
  const numbers = new Set([
    'port',
    'step',
    'epoch',
    'window',
    'depth',
    'seed',
    'bytes',
    'gpuHours',
    'maxSeconds',
    'limit',
    'value',
  ])
  const lists = new Set([
    'runs',
    'checkpoints',
    'metrics',
    'protect',
    'tags',
    'epochs',
    'roles',
    'exclusions',
    'inputs',
  ])
  const json = new Set(['config', 'observed', 'values', 'files', 'evidence'])
  for (let i = 0; i < tokens.length; i++) {
    const arg = tokens[i]
    if (arg === '--') {
      command = tokens.slice(i + 1)
      break
    }
    if (!arg.startsWith('--')) {
      words.push(arg)
      continue
    }
    const eq = arg.indexOf('=')
    const key = arg.slice(2, eq < 0 ? undefined : eq).replace(/-([a-z])/g, (_, c) => c.toUpperCase())
    if (!/^[a-z][a-z0-9A-Z]*$/.test(key) || Object.hasOwn(Object.prototype, key))
      throw Error('Invalid option name')
    if (flags.has(key)) {
      if (eq >= 0) throw Error('Use --' + key + ' alone')
      args[key] = true
      continue
    }
    const value = eq < 0 ? tokens[++i] : arg.slice(eq + 1)
    if (value == null || (eq < 0 && value.startsWith('--'))) throw Error('Missing value for --' + key)
    if (numbers.has(key)) {
      args[key] = Number(value)
      if (!Number.isFinite(args[key])) throw Error('Enter a number for --' + key)
    } else if (lists.has(key)) args[key] = value.split(',').filter(Boolean)
    else if (json.has(key)) args[key] = JSON.parse(value)
    else args[key] = value
  }
  return { words, args, command }
}

function output(result, fmt, action) {
  if (fmt === 'csv' && Array.isArray(result)) return csv(result)
  if (fmt === 'markdown' && action === 'context') {
    const lines = [
      '# ' + result.name,
      '',
      result.brief || result.objective || 'No brief yet.',
      '',
      '## Next action',
      result.next || 'No next action recorded.',
      '',
      '## Results',
      ...result.ranking.map((r) => '- ' + r.id + ' · ' + result.metric + ' ' + r.value + ' · ' + r.change),
      '',
      '## Attempts',
      ...result.attempts.flatMap((r) =>
        [
          '- ' + r.id + ' · ' + r.status + ' · ' + (r.brief || r.name || ''),
          r.best ? '  - Best checkpoint ' + r.best : '',
          r.missing.length ? '  - Missing files ' + r.missing.join(', ') : '',
          r.pendingBrief ? '  - Awaiting a brief' : '',
          r.error ? '  - ' + r.error : '',
        ].filter(Boolean),
      ),
      '',
      '## Current evidence',
      ...result.notes.map(
        (n) =>
          '- ' +
          n.author +
          ' · ' +
          n.text +
          ' ' +
          n.evidence
            .map((e) => '[' + e.run_id + (e.metric ? ' ' + e.metric + ' ' + e.value : '') + ']')
            .join(' '),
      ),
      '',
      '## Outstanding jobs',
      ...result.jobs
        .filter((j) => ['draft', 'queued', 'paused', 'running'].includes(j.status))
        .map((j) => '- ' + j.status + ' · ' + j.name),
      '',
      '## Budgets',
      JSON.stringify(result.budgets),
    ]
    return lines.join('\n')
  }
  if (fmt === 'markdown') return '~~~json\n' + JSON.stringify(result, null, 2) + '\n~~~'
  return JSON.stringify(result, null, 2)
}

function install(tool) {
  if (!['codex', 'claude', 'both'].includes(tool)) throw Error('Choose --tool codex, claude or both')
  const selected = tool === 'both' ? ['codex', 'claude'] : [tool]
  return selected.map((client) => {
    const folder = path.join(os.homedir(), client === 'codex' ? '.agents' : '.claude', 'skills', 'epochatlas')
    const src = path.join(import.meta.dirname, 'skills', 'epochatlas', 'SKILL.md')
    const dest = path.join(folder, 'SKILL.md')
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
    try {
      fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL)
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
      return { client, dest, status: 'already exists, left unchanged' }
    }
    return { client, dest, status: 'installed' }
  })
}

async function waitForScan(ctx, id) {
  let summary
  do {
    summary = await ctx.dispatch('scan.status', { id })
    if (summary.state === 'scanning') await delay(150)
  } while (summary.state === 'scanning')
  if (summary.state === 'failed') throw Error(summary.error)
  return summary
}

async function perform(ctx, words, command, opts) {
  let [action, ...rest] = words
  let args = opts
  if (action === 'call') {
    if (!rest[0] || rest.length > 2) throw Error('Use mlm call ACTION JSON or mlm call ACTION -')
    action = rest[0]
    const raw = rest[1] === '-' ? fs.readFileSync(0, 'utf8') : rest[1] || '{}'
    const data = JSON.parse(raw)
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Supply a JSON object')
    args = { ...data, ...opts }
  } else if (action === 'run' && command.length) {
    action = 'run.launch'
    args.command = command
  } else if (
    action === 'scan' &&
    !['start', 'import', 'reconcile', 'export', 'formats', 'status', 'watch'].includes(rest[0])
  ) {
    action = 'scan.start'
    args.root ??= rest[0]
  } else if (['drive', 'storage', 'queue', 'run', 'scan'].includes(action)) {
    if (!rest[0]) throw Error('Specify a subcommand')
    action += '.' + rest[0]
    if (command.length) args.command = command
  } else if (action === 'compare' && rest.length) args.runs = rest
  else if (action === 'search' && rest.length) args.query = rest.join(' ')
  if (action === 'run.launch' || action === 'queue.start') args.wait = !args.detach
  if (action === 'run.launch' || action === 'queue.enqueue') args.cwd ||= process.cwd()
  if (action === 'scan.import') await waitForScan(ctx, args.id)
  const result = await ctx.dispatch(action, args)
  if (action === 'scan.start') return [action, await waitForScan(ctx, result.id)]
  if (['drive.backup', 'drive.restore', 'drive.control'].includes(action) && result.id) {
    // A one-shot CLI process owns its transfer journal until the worker stops.
    let transfer
    do {
      transfer = ctx.metadata().transfers.find((t) => t.id === result.id)
      if (['running', 'queued'].includes(transfer?.status)) await delay(200)
      else break
    } while (true)
    if (transfer?.status === 'failed') throw Error(transfer.error)
    return [
      action,
      { ...result, status: transfer.status, progress: transfer.progress, verified: transfer.verified },
    ]
  }
  if (action === 'run.launch' && ['failed', 'interrupted', 'canceled'].includes(result.status))
    process.exitCode = result.exit > 0 && result.exit < 256 ? result.exit : 1
  return [action, result]
}

async function main() {
  const { words, args, command } = parse(process.argv.slice(2))
  const { human = false, project, format = 'json', actor, ...options } = args
  if (!words.length || args.help || words[0] === 'help') return console.log(help)
  if (words[0] === 'serve') {
    const { serve } = await import('./server.mjs')
    const server = await serve({ port: options.port ?? 0 })
    console.log(server.url)
    return
  }
  if (words[0] === 'skill' && words[1] === 'install') {
    if (!human) throw Error('Install the skill from a trusted terminal with --human')
    return console.log(JSON.stringify(install(options.tool), null, 2))
  }
  if (!['json', 'markdown', 'csv'].includes(format)) throw Error('Choose json, markdown or csv')
  const db = open()
  try {
    if (words[0] === 'mcp') {
      if (human) throw Error('MCP always uses agent permissions. Remove --human.')
      return await serveMCP(db, project)
    }
    const ctx = db.context(
      project || 'transformer',
      human,
      human ? 'Researcher' : actor ? 'Agent · ' + scrub(actor) : 'Agent',
      'cli',
    )
    const [action, result] = await perform(ctx, words, command, options)
    console.log(output(result, format, action))
  } finally {
    db.close()
  }
}

main().catch((e) => {
  const message =
    e instanceof SyntaxError
      ? 'Invalid JSON. Use - to read a JSON object from standard input.'
      : scrub(e.message)
  console.error(JSON.stringify({ error: message }))
  process.exitCode = 1
})
