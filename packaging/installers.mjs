import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { NtExecutable, NtExecutableResource } from 'pe-library'
import { Resource, Data } from 'resedit'

const version = JSON.parse(fs.readFileSync('package.json')).version
const numeric = version.split('-')[0].split('.').map(Number).concat(0)
const nsis = '3.0.4.1'
const checksum = 'VKMiizYdmNdJOWpRGz4trl4lD++BvYP2irAXpMilheUP0pc93iKlWAoP843Vlraj8YG19CVn0j+dCo/hURz9+Q=='
const icon = path.resolve('packaging/icon.ico')
const visit = (root, fn) => {
  for (const file of fs.readdirSync(root, { recursive: true })) {
    const actual = path.join(root, file)
    fn(file, actual, fs.lstatSync(actual))
  }
}
export function normalize(root) {
  fs.chmodSync(root, 0o755)
  visit(root, (name, file, st) => {
    if (!st.isSymbolicLink())
      fs.chmodSync(
        file,
        st.isDirectory() ||
          ['MLManager', 'mlm', 'chrome-sandbox', 'chrome_crashpad_handler', 'mlm-wsl'].includes(name)
          ? 0o755
          : 0o644,
      )
  })
}
export function windows(root, stage, out) {
  const file = path.join(root, 'MLManager.exe')
  const exe = NtExecutable.from(fs.readFileSync(file))
  const res = NtExecutableResource.from(exe)
  const group = Resource.IconGroupEntry.fromEntries(res.entries)[0]
  const image = Data.IconFile.from(fs.readFileSync(icon))
  Resource.IconGroupEntry.replaceIconsForResource(
    res.entries,
    group.id,
    group.lang,
    image.icons.map((x) => x.data),
  )
  const info = Resource.VersionInfo.fromEntries(res.entries)[0]
  info.setProductVersion(...numeric, 1033)
  info.setFileVersion(...numeric, 1033)
  info.setStringValues(
    { lang: 1033, codepage: 1200 },
    {
      FileDescription: 'ML Experiment Manager',
      ProductName: 'ML Experiment Manager',
      FileVersion: version,
      ProductVersion: version,
      CompanyName: 'ML Experiment Manager contributors',
      OriginalFilename: 'MLManager.exe',
      InternalName: 'MLManager',
    },
  )
  info.outputToResourceEntries(res.entries)
  res.outputResource(exe)
  fs.writeFileSync(file, Buffer.from(exe.generate()))
  const build = path.resolve('.runtime/build')
  fs.mkdirSync(build, { recursive: true })
  const tool = path.join(build, 'nsis.7z')
  if (!fs.existsSync(tool))
    execFileSync('curl', [
      '-fLsS',
      '--retry',
      '3',
      '-o',
      tool,
      'https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis-' +
        nsis +
        '/nsis-' +
        nsis +
        '.7z',
    ])
  if (createHash('sha512').update(fs.readFileSync(tool)).digest('base64') !== checksum)
    throw Error('NSIS tool checksum failed')
  const NSISDIR = path.join(stage, 'nsis')
  const seven = path.resolve('node_modules/7zip-bin/linux/x64/7za')
  fs.chmodSync(seven, 0o755)
  execFileSync(seven, ['x', tool, '-o' + NSISDIR])
  const nsisCompiler = path.join(NSISDIR, 'linux/makensis')
  fs.chmodSync(nsisCompiler, 0o755)
  const lines = [],
    dirs = []
  let bytes = 0
  visit(root, (name, _, stat) => {
    if (/["$\r\n*?]/.test(name)) throw Error('Unexpected packaged filename')
    const target = '"$INSTDIR\\' + name.replaceAll('/', '\\') + '"'
    if (stat.isDirectory()) dirs.push('RMDir ' + target)
    else {
      lines.push('Delete ' + target)
      bytes += stat.size
    }
  })
  const files = path.join(stage, 'uninstall.nsh')
  fs.writeFileSync(files, [...lines, ...dirs.reverse()].join('\n') + '\n')
  const output = path.join(out, 'MLManager-Windows-x64-Setup.exe')
  execFileSync(
    nsisCompiler,
    [
      '-V2',
      '-DVERSION=' + version,
      '-DNUMERIC=' + numeric.join('.'),
      '-DAPP_ICON=' + icon,
      '-DKB=' + Math.ceil(bytes / 1024),
      '-DOUTPUT=' + output,
      '-DSOURCE=' + root,
      '-DREMOVE_FILES=' + files,
      path.resolve('packaging/setup.nsi'),
    ],
    { env: { ...process.env, NSISDIR }, stdio: 'inherit' },
  )
  return output
}
export function ubuntu(root, stage, out) {
  const pkg = path.join(stage, 'ubuntu')
  const write = (filename, text, mode = 0o644) => {
    const file = path.join(pkg, filename)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
    fs.chmodSync(file, mode)
  }
  fs.cpSync(root, path.join(pkg, 'opt/ml-manager'), { recursive: true })
  fs.mkdirSync(path.join(pkg, 'usr/bin'), { recursive: true })
  for (const [cmd, file] of [
    ['mlm', 'mlm'],
    ['ml-manager', 'MLManager'],
  ])
    fs.symlinkSync('/opt/ml-manager/' + file, path.join(pkg, 'usr/bin', cmd))
  let size = 0
  visit(root, (_name, _file, stat) => (size += stat.size))
  write(
    'DEBIAN/control',
    `Package: ml-manager
Version: ${version.replace('-', '~')}
Architecture: amd64
Maintainer: ML Experiment Manager contributors <maintainers@ml-manager.invalid>
Section: science
Priority: optional
Installed-Size: ${Math.ceil(size / 1024)}
Depends: libc6 (>= 2.35), libgtk-3-0t64 | libgtk-3-0, libnss3, libasound2t64 | libasound2, libgbm1, libxss1, libxtst6, libx11-xcb1, libdrm2, libxkbcommon0, libatk-bridge2.0-0t64 | libatk-bridge2.0-0, libnotify4
Recommends: python3, git, libsecret-1-0
Description: Local catalog for machine learning experiments
 Track training jobs, analyze measurements and manage checkpoint copies.
 Includes the desktop application, command line interface and Python SDK.
`,
  )
  write(
    'usr/share/applications/ml-manager.desktop',
    `[Desktop Entry]
Type=Application
Name=ML Experiment Manager
Comment=Track experiments and manage checkpoints
Exec=/opt/ml-manager/MLManager
Icon=ml-manager
Terminal=false
Categories=Science;Development;
StartupWMClass=ml-experiment-manager
`,
  )
  write('usr/share/pixmaps/ml-manager.png', fs.readFileSync('web/icon.png'))
  // Ubuntu 24.04 restricts unprivileged user namespaces. Scope permission to this root-owned executable.
  write(
    'usr/share/ml-manager/apparmor',
    `abi <abi/4.0>,
include <tunables/global>
profile ml-manager /opt/ml-manager/MLManager flags=(unconfined) {
  userns,
}
`,
  )
  write(
    'DEBIAN/postinst',
    `#!/bin/sh
set -e
if [ "$1" = configure ] && [ -f /etc/apparmor.d/abi/4.0 ] && [ ! -e /etc/apparmor.d/opt.ml-manager.MLManager ] && command -v apparmor_parser >/dev/null && [ -d /sys/kernel/security/apparmor ]; then
  install -m644 /usr/share/ml-manager/apparmor /etc/apparmor.d/opt.ml-manager.MLManager
  apparmor_parser -r /etc/apparmor.d/opt.ml-manager.MLManager
fi
`,
    0o755,
  )
  write(
    'DEBIAN/prerm',
    `#!/bin/sh
set -e
if [ "$1" = remove ] && cmp -s /usr/share/ml-manager/apparmor /etc/apparmor.d/opt.ml-manager.MLManager; then
  if command -v apparmor_parser >/dev/null && [ -d /sys/kernel/security/apparmor ]; then
    apparmor_parser -R /etc/apparmor.d/opt.ml-manager.MLManager || true
  fi
  unlink /etc/apparmor.d/opt.ml-manager.MLManager
fi
`,
    0o755,
  )
  visit(pkg, (_name, file, st) => {
    if (st.isDirectory()) fs.chmodSync(file, 0o755)
  })
  const output = path.join(out, 'MLManager-Ubuntu-amd64.deb')
  execFileSync('dpkg-deb', ['--root-owner-group', '-Zxz', '-z1', '--build', pkg, output], {
    stdio: 'inherit',
  })
  return output
}
