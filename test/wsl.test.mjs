import { test } from 'node:test'
import assert from 'node:assert/strict'
import { handle } from '../core/wsl.mjs'

function fixture() {
  const project = { id: 'test', runs: [], jobs: [], transfers: [] }
  const d = {
    id: 'ubuntu',
    name: 'Ubuntu',
    version: 2,
    image: 'D:\\WSL\\Ubuntu\\ext4.vhdx',
    identity: 'drive:1',
    imageBytes: 50e9,
    running: true,
    host: { free: 30e9, total: 500e9 },
    guest: { free: 18e9, total: 100e9 },
  }
  const inventory = { host: 'Windows workstation', verified: true, platform: 'win32', distributions: [d] }
  const other = { id: 'other', name: 'Other project', running: 0 }
  const ctx = {
    human: true,
    read: () => structuredClone(project),
    edit: (f) => f(project),
    list: () => [other],
  }
  const call = (action, args) =>
    handle(ctx, action, { id: d.id, ...args }, async () => structuredClone(inventory))
  return { d, project, call, ctx, other, inventory }
}

test('C04 guest vs host measurements remain separate, protected jobs block guidance', async () => {
  const { d, project, call, other } = fixture()
  const current = await call('wsl.status')
  assert.equal(current.distributions[0].host.free, 30e9)
  assert.equal(current.distributions[0].guest.free, 18e9)
  assert.equal(current.distributions[0].eligible, false)
  await assert.rejects(call('wsl.review', { confirm: true }), /Running distributions/)
  d.running = false
  delete d.guest
  project.runs.push({ id: 'training', status: 'running', starred: true })
  const inactive = await call('wsl.status')
  assert.equal(inactive.distributions[0].previous, true)
  assert.equal(inactive.distributions[0].guest.free, 18e9)
  assert.equal(inactive.distributions[0].eligible, false)
  await assert.rejects(call('wsl.review', { confirm: true }), /Protected/)
  project.runs[0].status = 'completed'
  other.running = 1
  await assert.rejects(call('wsl.review', { confirm: true }), /Protected/)
  assert.equal(project.wslMaintenance, undefined)
})

test('C04 manual maintenance records zero without claiming virtual disk space as host recovery', async () => {
  const { d, call, ctx, inventory } = fixture()
  d.running = false
  await assert.rejects(call('wsl.review'), /Review/)
  const before = await call('wsl.review', { confirm: true })
  const measured = await call('wsl.measure', { record: before.id })
  assert.equal(measured.imageReduction, 0)
  assert.equal(measured.hostFreeChange, 0)
  const second = await call('wsl.review', { confirm: true })
  d.imageBytes -= 5e9
  d.host.free += 3e9
  const result = await call('wsl.measure', { record: second.id })
  assert.equal(result.imageReduction, 5e9)
  assert.equal(result.hostFreeChange, 3e9)
  const third = await call('wsl.review', { confirm: true })
  d.identity = 'replacement'
  await assert.rejects(call('wsl.measure', { record: third.id }), /same virtual disk/)
  inventory.verified = false
  await assert.rejects(call('wsl.review', { confirm: true }), /verify/)
  ctx.human = false
  await assert.rejects(call('wsl.status'), /researcher/)
})
