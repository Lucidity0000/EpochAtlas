// This module has no shutdown, optimize, mount, trim, or virtual disk write operation.
// Only a researcher can inspect distributions and record before/after measurements.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

const execute = promisify(execFile)
const now = () => new Date().toISOString()
const registry = [
  '$ErrorActionPreference="Stop"',
  '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
  '$entries=@(Get-ChildItem -LiteralPath "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss" | ForEach-Object {',
  '$d=Get-ItemProperty -LiteralPath $_.PSPath',
  '[PSCustomObject]@{name=$d.DistributionName;version=$d.Version;base=$d.BasePath;file=$d.VhdFileName;id=$_.PSChildName}',
  '})',
  'ConvertTo-Json -Compress -InputObject $entries',
].join('\n')

async function command(exe, args) {
  const { stdout } = await execute(exe, args, {
    timeout: 6000,
    windowsHide: true,
    encoding: 'buffer',
    maxBuffer: 1024 * 1024,
  })
  return stdout
    .toString(stdout.includes(0) ? 'utf16le' : 'utf8')
    .replace(/^\ufeff/, '')
    .trim()
}
async function disk(folder) {
  const s = await fs.statfs(folder)
  return { free: s.bavail * s.bsize, total: s.blocks * s.bsize, measured: now() }
}
async function inventory() {
  if (process.platform !== 'win32') {
    const distro = process.env.WSL_DISTRO_NAME
    return {
      host: os.hostname(),
      platform: process.platform,
      verified: false,
      distributions: distro ? [{ name: distro, id: distro, running: true, guest: await disk('/') }] : [],
      error: distro
        ? 'Open the Windows manager to measure the host disk.'
        : 'Virtual disk maintenance is available on a Windows WSL 2 host.',
    }
  }
  const system = path.join(process.env.SystemRoot, 'System32')
  const wsl = path.join(system, 'wsl.exe')
  const powershell = path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const lines = (raw) =>
    raw
      .split(/\r?\n/)
      .map((t) => t.trim())
      .filter(Boolean)
  const [rows, all, active] = await Promise.all([
    command(powershell, ['-NoProfile', '-NonInteractive', '-Command', registry]).then(JSON.parse),
    command(wsl, ['--list', '--quiet']).then(lines),
    command(wsl, ['--list', '--running', '--quiet']).then(lines),
  ])
  const verified =
    all.length > 0 &&
    all.every((name) => rows.some((d) => d.name === name)) &&
    rows.every((d) => all.includes(d.name)) &&
    active.every((name) => all.includes(name))
  const distributions = []
  for (const item of rows) {
    const d = { name: item.name, id: item.id, version: item.version, running: active.includes(item.name) }
    distributions.push(d)
    if (d.version !== 2) continue
    try {
      const file = item.file || 'ext4.vhdx'
      if (!path.isAbsolute(item.base) || path.basename(file) !== file || !/\.vhdx$/i.test(file))
        throw Error('Unknown virtual disk path')
      const image = path.join(item.base, file)
      const st = await fs.lstat(image, { bigint: true })
      if (!st.isFile() || st.ino === 0n) throw Error('Cannot confirm virtual disk identity')
      d.image = image
      d.identity = st.dev + ':' + st.ino
      d.imageBytes = Number(st.size)
      d.host = await disk(path.dirname(image))
    } catch (e) {
      d.error = e.message
    }
    // Never request a command in a stopped guest. Use a fixed utility and separate arguments.
    if (d.running && verified && !d.name.startsWith('-')) {
      try {
        const out = await command(wsl, [
          '--distribution',
          d.name,
          '--exec',
          '/bin/df',
          '-B1',
          '--output=size,avail',
          '/',
        ])
        const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(out.split('\n').at(-1))
        if (match) d.guest = { total: Number(match[1]), free: Number(match[2]), measured: now() }
      } catch {
        d.guestError = 'Linux free space could not be read.'
      }
    }
  }
  return {
    host: os.hostname(),
    platform: process.platform,
    distributions,
    verified,
    error: verified ? undefined : 'Windows could not verify all registered and running distributions.',
  }
}

export function assess(inventory, project, list) {
  const blocks = [],
    protectedWork = []
  if (!inventory.verified || inventory.platform !== 'win32')
    blocks.push(inventory.error || 'Cannot verify distribution activity.')
  if (!list) blocks.push('Cannot check other projects for active work.')
  for (const p of list || []) {
    if (p.id !== project.id && (p.running || p.busy)) protectedWork.push(p.name + ' · active work')
  }
  for (const r of project.runs)
    if (['running', 'queued'].includes(r.status)) protectedWork.push(r.id + ' · ' + r.status)
  for (const j of project.jobs)
    if (
      ['starting', 'queued', 'running', 'paused'].includes(j.status) &&
      !project.runs.some((r) => r.id === j.run)
    )
      protectedWork.push(j.name + ' · ' + j.status)
  for (const t of project.transfers)
    if (['running', 'queued'].includes(t.status)) protectedWork.push(t.kind + ' · transfer')
  if (protectedWork.length) blocks.push('Protected work is active. Wait for it to finish.')
  const active = inventory.distributions.filter((d) => d.running)
  if (active.length)
    blocks.push(
      'Running distributions may contain unsaved work. Review them and close them manually before maintenance.',
    )
  const distributions = inventory.distributions.map((d) => {
    const guest =
      d.guest ||
      project.wslGuest?.find((entry) => entry.id === d.id && entry.machine === inventory.host)?.guest
    return {
      ...d,
      guest,
      previous: !!guest && !d.guest,
      upperBound: guest && Number.isFinite(d.imageBytes) ? Math.min(d.imageBytes, guest.free) : undefined,
      eligible: !blocks.length && d.version === 2 && !!d.identity && !!d.host && !d.error,
    }
  })
  return { ...inventory, distributions, blocks, protectedWork, time: now() }
}

export async function handle(ctx, action, a = {}, inspect = inventory) {
  if (!ctx.human) throw Error('Only the researcher can review WSL maintenance')
  const state = await inspect().catch(() => ({
    verified: false,
    platform: process.platform,
    distributions: [],
    error: 'Could not verify WSL activity. Check the installation and Windows permissions.',
  }))
  const p = ctx.read()
  const status = assess(state, p, ctx.list?.())
  if (action === 'wsl.status') {
    if (state.distributions.some((d) => d.guest))
      ctx.edit((project) => {
        for (const d of state.distributions.filter((x) => x.guest)) {
          project.wslGuest = (project.wslGuest || []).filter((x) => x.id !== d.id || x.machine !== state.host)
          project.wslGuest.push({ id: d.id, machine: state.host, guest: d.guest })
        }
      })
    return status
  }
  const d = status.distributions.find((row) => row.id === a.id)
  if (!d?.eligible)
    throw Error(status.blocks.join(' ') || d?.error || 'A verified, inactive WSL 2 disk is required')
  if (action === 'wsl.review') {
    if (a.confirm !== true) throw Error('Review affected distributions, backups and interruption risks first')
    const record = { id: randomUUID(), host: status.host, started: status.time, before: d }
    ctx.edit((project) => (project.wslMaintenance ??= []).unshift(record))
    return record
  }
  if (action === 'wsl.measure')
    return ctx.edit((project) => {
      const record = project.wslMaintenance?.find((r) => r.id === a.record)
      if (
        !record ||
        record.ended ||
        record.host !== status.host ||
        record.before.id !== d.id ||
        record.before.image !== d.image ||
        record.before.identity !== d.identity
      )
        throw Error('Review the same virtual disk again before measuring')
      record.after = d
      record.ended = status.time
      record.imageReduction = record.before.imageBytes - d.imageBytes
      record.hostFreeChange = d.host.free - record.before.host.free
      return record
    })
  throw Error('Unknown WSL operation')
}
