// Build portable archives and native installers on Linux x64.
import { normalize, ubuntu, windows as setup } from './packaging/installers.mjs'
import {
  existsSync,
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
await import('./build.mjs')
const version = JSON.parse(readFileSync('node_modules/electron/package.json')).version
const checks = JSON.parse(readFileSync('node_modules/electron/checksums.json'))
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')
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
    execFileSync('curl', [
      '-fLsS',
      '--retry',
      '2',
      '-o',
      download,
      'https://github.com/electron/electron/releases/download/v' + version + '/' + archive,
    ])
    if (sha(download) !== checks[archive]) throw Error('Electron runtime checksum mismatch')
    renameSync(download, runtime)
  }
  if (sha(runtime) !== checks[archive]) throw Error('Electron runtime checksum mismatch')
  const stage = mkdtempSync(resolve('.runtime/assemble-'))
  const root = join(stage, 'EpochAtlas')
  execFileSync('unzip', ['-qo', runtime, '-d', root])
  renameSync(
    join(root, windows ? 'electron.exe' : 'electron'),
    join(root, windows ? 'EpochAtlas.exe' : 'EpochAtlas'),
  )
  const dir = join(root, 'resources/app')
  mkdirSync(dir, { recursive: true })
  for (const file of [
    'dist',
    'core',
    'cli.mjs',
    'desktop.cjs',
    'server.mjs',
    'package.json',
    'node_modules/yaml',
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
  ]) {
    if (existsSync(file))
      cpSync(file, join(dir, file), { recursive: true, filter: (f) => !f.includes('__pycache__') })
  }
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
    if (existsSync(name)) cpSync(name, join(root, name))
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
  if (windows) {
    const archive = join(stage, 'windows.zip')
    execFileSync('zip', ['-q', '-r', '-1', archive, 'EpochAtlas'], { cwd: stage })
    renameSync(archive, output)
  } else execFileSync('tar', ['-I', 'gzip -1', '-cf', output, 'EpochAtlas'], { cwd: stage })
  console.log(sha(output), output)
}
