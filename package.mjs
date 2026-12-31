// Build portable archives and native installers on Linux x64.
import { normalize, ubuntu, windows as setup } from './packaging/installers.mjs'
import {
  closeSync,
  existsSync,
  globSync,
  openSync,
  readSync,
  rmSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  cpSync,
  chmodSync,
  renameSync,
  mkdtempSync,
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
process.chdir(fileURLToPath(new URL('.', import.meta.url)))
const { outputs } = await import('./build.mjs')
const version = JSON.parse(readFileSync('node_modules/electron/package.json')).version
const checks = JSON.parse(readFileSync('node_modules/electron/checksums.json'))
// Hash the runtime and finished packages without holding each archive in RAM.
function sha(file) {
  const hash = createHash('sha256')
  const chunk = Buffer.allocUnsafe(1024 * 1024)
  const fd = openSync(file, 'r')
  try {
    for (let bytes; (bytes = readSync(fd, chunk));) hash.update(chunk.subarray(0, bytes))
    return hash.digest('hex')
  } finally {
    closeSync(fd)
  }
}
const run = (command, args, cwd) => execFileSync(command, args, { cwd, stdio: 'inherit' })
const out = resolve('out')
mkdirSync(out, { recursive: true })
mkdirSync('.runtime', { recursive: true })
const platforms = process.argv.length > 2 ? process.argv.slice(2) : ['linux', 'win32']
for (const platform of platforms) {
  if (!['linux', 'win32'].includes(platform)) throw Error('Use linux or win32')
  const windows = platform === 'win32'
  const archive = 'electron-v' + version + '-' + platform + '-x64.zip'
  const runtime = resolve('.runtime/' + archive)
  if (!existsSync(runtime)) {
    const download = runtime + '.download'
    run('curl', [
      '-fLsS',
      '--retry',
      '2',
      '-o',
      download,
      'https://github.com/electron/electron/releases/download/v' + version + '/' + archive,
    ])
    if (sha(download) !== checks[archive]) throw Error('Electron runtime checksum mismatch')
    renameSync(download, runtime)
  } else if (sha(runtime) !== checks[archive]) throw Error('Electron runtime checksum mismatch')
  const stage = mkdtempSync(resolve('.runtime/assemble-'))
  try {
    assemble(stage, runtime, windows)
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}
function assemble(stage, runtime, windows) {
  const root = join(stage, 'EpochAtlas')
  run('unzip', ['-qo', runtime, '-d', root])
  renameSync(
    join(root, windows ? 'electron.exe' : 'electron'),
    join(root, windows ? 'EpochAtlas.exe' : 'EpochAtlas'),
  )
  const dir = join(root, 'resources/app')
  mkdirSync(dir, { recursive: true })
  for (const file of [
    ...outputs,
    'core',
    'cli.mjs',
    'desktop.cjs',
    'server.mjs',
    'package.json',
    'node_modules/yaml/LICENSE',
    'node_modules/yaml/package.json',
    ...globSync('node_modules/yaml/dist/**/*.js', { exclude: ['**/test-events.js'] }),
    'skills',
    'sdk',
    'AGENTS-GUIDE.md',
    'README.md',
    'STORAGE.md',
    'STATUS.md',
    'DISCOVERY.md',
    'CHARTS.md',
    'RESEARCH.md',
    'SPEC.md',
    'docs/EpochAtlas-overview.png',
  ])
    cpSync(file, join(dir, file), { recursive: true, filter: (f) => !f.includes('__pycache__') })
  cpSync('sdk', join(root, 'sdk'), { recursive: true, filter: (f) => !f.includes('__pycache__') })
  for (const name of [
    'README.md',
    'AGENTS-GUIDE.md',
    'STORAGE.md',
    'STATUS.md',
    'DISCOVERY.md',
    'CHARTS.md',
    'RESEARCH.md',
    'SPEC.md',
    'docs/EpochAtlas-overview.png',
  ])
    cpSync(name, join(root, name))
  cpSync('dist/NOTICES.txt', join(root, 'NOTICES.txt'))
  if (windows) {
    writeFileSync(
      join(root, 'mlm.cmd'),
      '@echo off\r\nsetlocal\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"%~dp0EpochAtlas.exe" "%~dp0resources\\app\\cli.mjs" %*\r\n',
    )
    cpSync(join(root, 'mlm.cmd'), join(root, 'epochatlas.cmd'))
    cpSync('mlm-wsl', join(root, 'mlm-wsl'))
  } else {
    writeFileSync(
      join(root, 'mlm'),
      '#!/bin/sh\nDIR="$(dirname "$(readlink -f "$0")")"\nexport ELECTRON_RUN_AS_NODE=1\nexec "$DIR/EpochAtlas" "$DIR/resources/app/cli.mjs" "$@"\n',
      { mode: 0o755 },
    )
    cpSync(join(root, 'mlm'), join(root, 'epochatlas'))
    for (const file of ['epochatlas', 'EpochAtlas', 'mlm', 'chrome_crashpad_handler', 'chrome-sandbox'])
      chmodSync(join(root, file), 0o755)
  }
  normalize(root)
  const installer = windows ? setup(root, stage, out) : ubuntu(root, stage, out)
  console.log(sha(installer), installer)
  const output = join(out, windows ? 'EpochAtlas-Windows-x64.zip' : 'EpochAtlas-Linux-x64.tar.gz')
  const archive = join(stage, windows ? 'windows.zip' : 'linux.tar.gz')
  if (windows) run('zip', ['-q', '-r', '-6', archive, 'EpochAtlas'], stage)
  else run('tar', ['-I', 'gzip -6', '-cf', archive, 'EpochAtlas'], stage)
  renameSync(archive, output)
  console.log(sha(output), output)
}
