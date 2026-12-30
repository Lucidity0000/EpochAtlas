// All commands here require a human-approved operation. Never execute discovered
// training code to inspect dependencies or to populate the environment selector.
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { identifyFile, digest, sanitized, scrub } from './recorder.mjs'
const execute = promisify(execFile)
const now = () => new Date().toISOString()
const need = (ok, reason) => {
  if (!ok) throw Error(reason)
}
const readVersions = [
  'import importlib.metadata as m, json, platform, sys',
  'packages = {p.metadata.get("Name", "").lower(): p.version for p in m.distributions()}',
  'keys = ["torch","tensorflow","numpy","jax","transformers","scikit-learn","lightning","onnxruntime","nvidia-cuda-runtime-cu12","nvidia-cudnn-cu12"]',
  'print(json.dumps({"python":sys.version.split()[0],"machine":platform.machine(),"platform":platform.platform(),"processor":platform.processor(),"packages":{k:packages[k] for k in keys if k in packages}}))',
].join('\n')
const options = { windowsHide: true, timeout: 90000, maxBuffer: 1024 * 1024 }
const python = () => (process.platform === 'win32' ? 'python' : 'python3')
async function interpreter(python, distribution) {
  if (!distribution) return { cmd: python, prefix: [] }
  need(
    process.platform === 'win32' && /^[\p{L}\p{N}._ -]+$/u.test(distribution),
    'WSL requires a Windows host and a registered distribution',
  )
  return {
    cmd: path.join(process.env.SystemRoot, 'System32', 'wsl.exe'),
    prefix: ['--distribution', distribution, '--exec', python],
  }
}
export async function environment(bin = python(), distro) {
  const { cmd, prefix } = await interpreter(bin, distro)
  const { stdout } = await execute(cmd, [...prefix, '-I', '-B', '-c', readVersions], options)
  const data = JSON.parse(stdout)
  try {
    const query = ['--query-gpu=uuid,name,driver_version', '--format=csv,noheader']
    const { stdout } = distro
      ? await execute(cmd, [...prefix.slice(0, -1), 'nvidia-smi', ...query], options)
      : await execute('nvidia-smi', query, options)
    data.gpus = stdout.trim().split(/\r?\n/)
  } catch {}
  return { ...data, bin, distro }
}

export function compareOutputs(before, after, tolerance) {
  need(Number.isFinite(tolerance) && tolerance >= 0, 'Tolerance must be finite and nonnegative')
  let compared = 0,
    maximum = 0,
    structural = false
  const differences = []
  function visit(a, b, key, depth) {
    if (depth > 64) throw Error('Reference output nesting is too deep')
    if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
      a.forEach((item, i) => visit(item, b[i], key + '[' + i + ']', depth + 1))
      return
    }
    if (
      a &&
      b &&
      typeof a === 'object' &&
      typeof b === 'object' &&
      !Array.isArray(a) &&
      !Array.isArray(b) &&
      JSON.stringify(Object.keys(a).sort()) === JSON.stringify(Object.keys(b).sort())
    ) {
      for (const k of Object.keys(a)) visit(a[k], b[k], key + '.' + k, depth + 1)
      return
    }
    compared++
    if (a === b) return
    const delta = Number.isFinite(a) && Number.isFinite(b) ? Math.abs(a - b) : null
    if (delta === null) structural = true
    else maximum = Math.max(maximum, delta)
    if (differences.length < 100) differences.push({ path: key, delta })
  }
  visit(before, after, '$', 0)
  return {
    compared,
    maximum,
    structural,
    differences,
    status: !compared
      ? 'Inconclusive'
      : structural || maximum > tolerance
        ? 'Outside tolerance'
        : maximum === 0
          ? 'Exact match'
          : 'Within tolerance',
  }
}

async function boundedCommand(program, args, input) {
  return new Promise((resolve, reject) => {
    const proc = spawn(program, args, { windowsHide: true, shell: false, timeout: options.timeout })
    let size = 0,
      out = '',
      err = ''
    for (const [name, stream] of [
      ['out', proc.stdout],
      ['err', proc.stderr],
    ]) {
      stream.setEncoding('utf8')
      stream.on('data', (text) => {
        size += Buffer.byteLength(text)
        if (size > options.maxBuffer) {
          proc.kill()
          return
        }
        if (name === 'out') out += text
        else err += text
      })
    }
    proc.stdin.on('error', () => {})
    proc.on('error', reject)
    proc.on('close', (code) => {
      if (size > options.maxBuffer || code !== 0)
        return reject(Error('Reference execution failed. ' + scrub(err).slice(0, 300)))
      try {
        resolve(JSON.parse(out))
      } catch {
        reject(Error('The reference script must print one JSON value'))
      }
    })
    proc.stdin.end(input)
  })
}

async function runReference(plan, bin, distro, input) {
  const env = await environment(bin, distro)
  const { cmd, prefix } = await interpreter(bin, distro)
  let script = plan.script.path
  if (distro) {
    const result = await execute(cmd, [...prefix.slice(0, -1), 'wslpath', '-u', script], options)
    script = result.stdout.trim()
  }
  const output = await boundedCommand(cmd, [...prefix, '-I', '-B', script], input)
  return { env, output }
}
async function previewReference(a) {
  need(
    path.isAbsolute(a.script || '') && path.isAbsolute(a.input || ''),
    'Choose absolute paths for the reference script and JSON input',
  )
  need((await fs.stat(a.input)).size <= 1024 * 1024, 'Use a private JSON input up to 1 MiB')
  const files = await Promise.all([identifyFile(a.script, 'source'), identifyFile(a.input, 'data')])
  const file = (f) => ({ path: f.path, size: f.size, sha256: f.sha256, identity: f.identity })
  const plan = {
    script: file(files[0]),
    input: file(files[1]),
    first: a.first || python(),
    second: a.second || python(),
    distribution: a.distribution || '',
    tolerance: Number(a.tolerance ?? 0),
  }
  need(Number.isFinite(plan.tolerance) && plan.tolerance >= 0, 'Enter a nonnegative tolerance')
  return { ...plan, fingerprint: digest(JSON.stringify(plan)) }
}
export async function referenceAction(ctx, action, a, runner = runReference) {
  need(ctx.human, 'Only researchers can run a reference script')
  const plan = await previewReference(a)
  if (action === 'run.reference.preview') return plan
  need(
    a.confirm === true && a.fingerprint === plan.fingerprint,
    'Review the script and input again. The requested reference changed.',
  )
  const input = await fs.readFile(plan.input.path)
  need(digest(input) === plan.input.sha256, 'Reference input changed')
  JSON.parse(input.toString('utf8'))
  const record = { id: randomUUID(), created: now(), actor: ctx.actor, ...plan, status: 'Inconclusive' }
  try {
    const first = await runner(plan, plan.first, null, input)
    record.firstEnvironment = first.env
    need(
      (await previewReference(a)).fingerprint === plan.fingerprint,
      'Reference changed during first execution',
    )
    const second = await runner(plan, plan.second, plan.distribution, input)
    record.secondEnvironment = second.env
    need(
      (await previewReference(a)).fingerprint === plan.fingerprint,
      'Reference changed during second execution',
    )
    const keys = new Set([...Object.keys(first.env), ...Object.keys(second.env)])
    record.drift = [...keys].filter((k) => JSON.stringify(first.env[k]) !== JSON.stringify(second.env[k]))
    record.hashes = [first.output, second.output].map((o) => digest(JSON.stringify(o)))
    Object.assign(record, compareOutputs(first.output, second.output, plan.tolerance))
  } catch (e) {
    record.error = scrub(e.message).slice(0, 700)
  }
  return ctx.edit((p) => {
    ;(p.references ??= []).unshift(record)
    return record
  })
}

// The training environment can be rebuilt without resolving or downloading any
// packages. Only a fully pinned, hash-checked, local wheelhouse is accepted.
export async function prepareEnvironment(ctx, a) {
  need(ctx.human && a.confirm === true, 'Approve creation of a new local Python environment first')
  const requirements = await identifyFile(a.requirements, 'config')
  const location = await fs.realpath(a.wheelhouse)
  need((await fs.stat(location)).isDirectory(), 'Choose an existing wheelhouse')
  need(requirements.size < 2_000_000, 'The requirements lock exceeds the supported size')
  const text = await fs.readFile(requirements.path, 'utf8')
  need(digest(text) === requirements.sha256, 'The lock file changed')
  const lines = text
    .replace(/\\\r?\n/g, ' ')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith('#'))
  need(
    lines.length &&
      lines.every((s) => /^[a-zA-Z0-9_.-]+==[a-zA-Z0-9_.+!-]+(?:\s+--hash=sha256:[a-fA-F0-9]{64})+$/.test(s)),
    'Use pinned name==version entries with at least one SHA-256 hash. URLs and pip directives are not allowed.',
  )
  const id = randomUUID(),
    base = path.resolve(ctx.home, 'environments')
  await fs.mkdir(base, { recursive: true, mode: 0o700 })
  const dir = path.join(base, id)
  await fs.mkdir(dir, { mode: 0o700 })
  const frozen = path.join(dir, 'requirements.lock')
  await fs.writeFile(frozen, lines.join('\n') + '\n', { flag: 'wx', mode: 0o600 })
  const bin = path.join(dir, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  const env = {
    ...process.env,
    PIP_CONFIG_FILE: os.devNull,
    PIP_NO_INDEX: '1',
    PIP_DISABLE_PIP_VERSION_CHECK: '1',
  }
  const settings = { ...options, timeout: 600000, env }
  const record = {
    id,
    created: now(),
    owner: ctx.actor,
    bin,
    requirements,
    wheelhouse: location,
    base: a.python || python(),
  }
  try {
    await execute(record.base, ['-I', '-m', 'venv', dir], settings)
    await execute(
      bin,
      [
        '-I',
        '-m',
        'pip',
        '--isolated',
        'install',
        '--no-index',
        '--no-cache-dir',
        '--no-deps',
        '--only-binary=:all:',
        '--require-hashes',
        '--find-links',
        location,
        '-r',
        frozen,
      ],
      settings,
    )
    // Prevent a wheel from triggering remote dependency lookups. Validate the
    // complete, explicitly declared transitive set after installing local files.
    await execute(bin, ['-I', '-m', 'pip', '--isolated', 'check'], settings)
    record.environment = await environment(bin)
    record.status = 'ready'
  } catch (e) {
    record.status = 'failed'
    record.error = scrub(e.stderr || e.message).slice(-1500)
  }
  return ctx.edit((p) => {
    ;(p.preparedEnvironments ??= []).unshift(record)
    return record
  })
}
