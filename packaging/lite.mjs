// Browser mode uses the host's Node 24 installation and browser.
import { execFileSync } from 'node:child_process'
import { cpSync, globSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { outputs } from '../build.mjs'
import manifest from '../package.json' with { type: 'json' }

const { name, version, type, engines, dependencies, scripts } = manifest
const readme = `# EpochAtlas Lite ${version}

Before upgrading, finish active jobs and transfers, save a catalog snapshot
in Settings and close older clients. First use upgrades older EpochAtlas
catalogs to schema 3 and saves a verified copy. Older clients cannot open
the upgraded catalog. See [storage and recovery](STORAGE.md).

Install Node.js 24 and extract the whole ZIP. Open PowerShell on Windows or
a terminal on Linux in the extracted EpochAtlas-Lite folder. Run

    node cli.mjs serve

Open the printed loopback URL in a trusted modern browser on this computer.
Keep the URL private and never forward its port. Enter file paths directly.
Leave the terminal open for watches and queued work. Press Ctrl+C to stop
the server. The default catalog is in the .mlm folder in your home directory.
Keep a separate backup of your training data.

## Record a real CPU training run

Create a project and copy its ID from Settings. In a second terminal in
this folder, replace PROJECT_ID below. The example requires Python 3.10+
and uses only its standard library. On Windows use python in place of python3.

    node cli.mjs run --human --project PROJECT_ID --cwd sdk --seed 42 -- python3 example.py

See [the Python SDK](sdk/README.md), [folder import](DISCOVERY.md) and
[the CLI guide](AGENTS-GUIDE.md). Use node cli.mjs in place of mlm.
The native folder picker, desktop notifications and Windows WSL helper
require the desktop package. Third-party licenses are in dist/NOTICES.txt.
`

mkdirSync('out', { recursive: true })
const stage = mkdtempSync(resolve('out/.lite-'))
const root = join(stage, 'EpochAtlas-Lite')
try {
  // Only ship this build's outputs. Old hashed chunks can coexist in dist.
  for (const file of [
    ...outputs,
    ...globSync('core/*.mjs'),
    'cli.mjs',
    'server.mjs',
    'skills/epochatlas/SKILL.md',
    'sdk/README.md',
    'sdk/epochatlas.py',
    'sdk/mlm.py',
    'sdk/example.py',
    'sdk/evaluate.py',
    'AGENTS-GUIDE.md',
    'CHARTS.md',
    'DISCOVERY.md',
    'RESEARCH.md',
    'STORAGE.md',
    'node_modules/yaml/LICENSE',
    'node_modules/yaml/package.json',
    ...globSync('node_modules/yaml/dist/**/*.js', { exclude: ['**/test-events.js'] }),
  ])
    cpSync(file, join(root, file))
  writeFileSync(join(root, 'README.md'), readme)
  const runtime = {
    name,
    version,
    private: true,
    type,
    engines,
    dependencies,
    scripts: { start: scripts.start },
  }
  writeFileSync(join(root, 'package.json'), JSON.stringify(runtime, null, 2) + '\n')
  const zip = 'EpochAtlas-Lite.zip'
  execFileSync('zip', ['-q', '-r', '-X', '-9', zip, 'EpochAtlas-Lite'], { cwd: stage, stdio: 'inherit' })
  renameSync(join(stage, zip), join('out', zip))
  console.log(join('out', zip))
} finally {
  rmSync(stage, { recursive: true, force: true })
}
