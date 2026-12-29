import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { open } from '../core/catalog.mjs'
import { rpc } from '../core/mcp.mjs'

const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
const execute = promisify(execFile)
const root = path.resolve(import.meta.dirname, '..')
const cli = path.join(root, 'cli.mjs')

function fixture(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mlm-automation-'))
  const home = path.join(folder, 'state')
  const env = {
    ...process.env,
    MLM_HOME: home,
    HOME: folder,
    USERPROFILE: folder,
    PYTHONPATH: path.join(root, 'sdk'),
    MLM_CLI: cli,
    MLM_NODE: process.execPath,
    PYTHONDONTWRITEBYTECODE: '1',
  }
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }))
  return {
    folder,
    home,
    env,
    invoke: async (...args) => (await execute(process.execPath, [cli, ...args], { env, cwd: folder })).stdout,
  }
}

test('CLI reads, plot export, permission boundary and safe skill installation', async (t) => {
  const { invoke } = fixture(t)
  const context = await invoke('context', '--project', 'transformer', '--format', 'markdown')
  assert.match(context, /R006/)
  const data = await invoke('plot', '--metrics', 'val_accuracy,val_loss', '--runs', 'R006', '--format', 'csv')
  assert.match(data, /R006-E75/)
  const rows = JSON.parse(await invoke('compare', 'R005', 'R006', '--baseline', 'R005'))
  assert.equal(rows[1].change, '+1.2 percentage points')
  const plan = JSON.parse(
    await invoke('drive', 'preview', '--run', 'R006', '--epochs', '75,100', '--include', 'weights'),
  )
  assert.equal(plan.bytes, 4_800_000_000)
  await assert.rejects(invoke('call', 'run.register', '{"human":true}'), /Permission denied/)
  const installed = JSON.parse(await invoke('skill', 'install', '--tool', 'both', '--human'))
  for (const item of installed)
    assert.match(fs.readFileSync(item.dest, 'utf8'), /name: ml-experiment-manager/)
  assert.match(await invoke('skill', 'install', '--tool', 'codex', '--human'), /left unchanged/)
})

test('MCP exposes scoped tools and checks project permissions', async (t) => {
  const { home } = fixture(t)
  const c = open(home)
  t.after(() => c.close())
  const request = (method, params) => rpc(c, { jsonrpc: '2.0', id: 4, method, params }, 'transformer')
  const init = await request('initialize', { protocolVersion: '2025-06-18' })
  assert.equal(init.result.protocolVersion, '2025-06-18')
  const names = (await request('tools/list')).result.tools.map((tool) => tool.name)
  assert.ok(names.includes('mlm_drive_preview'))
  assert.ok(!names.includes('mlm_run_launch'))
  const invoke = (name, args) => request('tools/call', { name, arguments: args })
  const summary = await invoke('mlm_context', {})
  assert.equal(summary.result.structuredContent.result.id, 'transformer')
  const wrong = await invoke('mlm_context', { project: 'elsewhere' })
  assert.equal(wrong.result.isError, true)
  const denied = await invoke('mlm_run_register', { name: 'failed' })
  assert.equal(denied.result.isError, true)
  c.context('transformer').edit((p) => {
    p.settings.permissions = { annotate: true }
  })
  const accepted = await invoke('mlm_run_register', { name: 'allowed' })
  assert.equal(accepted.result.structuredContent.result.status, 'running')
  const override = await invoke('mlm_context', { human: true })
  assert.equal(override.error.code, -32602)
})

test('Python SDK joins the managed CLI attempt and captures exact checkpoint links', async (t) => {
  const { folder, invoke } = fixture(t)
  fs.writeFileSync(
    path.join(folder, 'train.py'),
    [
      'from mlm import Run',
      'with Run() as run:',
      '    run.heartbeat(observed={"dropout": 0.3})',
      '    weight = run.output / "model.pt"',
      '    weight.write_text("example")',
      '    cp = run.checkpoint(weight, epoch=5)',
      '    run.log({"val_loss": 0.123}, epoch=5, checkpoint=cp)',
    ].join('\n'),
  )
  const r = JSON.parse(await invoke('run', '--human', '--experiment', 'demo', '--', python, 'train.py'))
  assert.equal(r.status, 'completed')
  assert.equal(r.observed.dropout, 0.3)
  assert.equal(r.points[0].checkpoint, r.checkpoints[0].id)
  assert.equal(r.points[0].values.val_loss, 0.123)
})

test('C05 Python offline spool replays through CLI without duplicating events', async (t) => {
  const { folder, env, invoke } = fixture(t)
  const script = [
    'import mlm',
    'with mlm.Run(project="transformer", host="machine2", remoteId="ext-3", spool="run.jsonl") as r:',
    '    r.log({"reward": 5}, step=1)',
    '    r.heartbeat(gpuHours=0.75)',
    'for i in range(2):',
    '    mlm.replay("run.jsonl","transformer",human=True)',
  ].join('\n')
  await execute(python, ['-c', script], { cwd: folder, env })
  const p = JSON.parse(await invoke('get', '--human'))
  const matches = p.runs.filter((r) => r.remoteId === 'ext-3')
  assert.equal(matches.length, 1)
  assert.equal(matches[0].gpuHours, 0.75)
  assert.equal(matches[0].points.length, 1)
  assert.equal(matches[0].status, 'completed')
})
