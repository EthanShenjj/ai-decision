import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'darwin') throw Error('This scheduler requires macOS')
const label = 'local.ai-decision.login-1772'
const target = 'gui/' + process.getuid()
const file = join(homedir(), 'Library/LaunchAgents', label + '.plist')
const root = dirname(dirname(fileURLToPath(import.meta.url)))
const log = join(homedir(), 'Library/Logs/Looptavi/login-1772.log')
const legacyLog = join(root, '.data', 'login-1772.log')
const node = join(
  homedir(),
  '.nvm/versions/node/v' + readFileSync(join(root, '.nvmrc'), 'utf8').trim() + '/bin/node',
)
const exe = existsSync(node) ? node : process.execPath
const path = [
  dirname(exe),
  join(homedir(), '.local/bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '/usr/bin',
  '/bin',
].join(':')
const esc = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
// launchd opens standard streams before Node starts. A Desktop project may
// be unreadable to xpcproxy, causing EX_CONFIG with no application logs.
function plist(legacy) {
  const stream = legacy ? legacyLog : log
  const args = legacy
    ? [exe, '--import', 'tsx', 'scripts/login-1772.ts']
    : [
        exe,
        '--import',
        import.meta.resolve('tsx'),
        join(root, 'scripts/login-1772.ts'),
        '--launch-agent',
      ]
  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>WorkingDirectory</key><string>${esc(legacy ? root : homedir())}</string>
<key>ProgramArguments</key><array>${args.map((a) => '<string>' + esc(a) + '</string>').join('')}</array>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${esc(path)}</string></dict>
<key>RunAtLoad</key><true/>
<key>StartInterval</key><integer>900</integer>
<key>StandardOutPath</key><string>${esc(stream)}</string>
<key>StandardErrorPath</key><string>${esc(stream)}</string>
</dict></plist>
`
}
function status() {
  const result = spawnSync('/bin/launchctl', ['print', target + '/' + label], { encoding: 'utf8' })
  if (result.error) throw result.error
  return {
    loaded: result.status === 0,
    path: result.stdout.match(/^\s*path = (.+)$/m)?.[1],
    lastExit: result.stdout.match(/^\s*last exit code = (.+)$/m)?.[1],
  }
}
const ctl = (...args) => execFileSync('/bin/launchctl', args, { stdio: 'inherit' })
const previous = existsSync(file) && lstatSync(file).isFile() ? readFileSync(file, 'utf8') : undefined
const legacy = previous === plist(true)
const current = previous === plist(false)
const before = status()
const command = process.argv[2]
if (command === 'status') {
  console.log(
    JSON.stringify(
      {
        label,
        loaded: before.loaded,
        lastExit: before.lastExit,
        template: legacy ? 'legacy' : current ? 'v350' : previous ? 'custom' : 'missing',
        log: legacy ? legacyLog : current ? log : undefined,
      },
      null,
      2,
    ),
  )
  process.exit(0)
}
if ((existsSync(file) && !legacy && !current) || (before.loaded && (!previous || before.path !== file)))
  throw Error('Existing job differs. Inspect ' + file)

// Only the two byte-for-byte templates above can be migrated or removed.
// Stage a validated replacement before stopping a loaded job; restore its
// previous configuration if launchctl cannot load the replacement.
function install(content) {
  if (previous === content) {
    if (!before.loaded) ctl('bootstrap', target, file)
    return
  }
  const temp = file + '.stage-' + process.pid
  writeFileSync(temp, content, { mode: 0o600, flag: 'wx' })
  try {
    execFileSync('/usr/bin/plutil', ['-lint', temp])
    if (before.loaded) ctl('bootout', target + '/' + label)
    let replaced = false
    try {
      renameSync(temp, file)
      replaced = true
      ctl('bootstrap', target, file)
      if (!status().loaded) throw Error('Agent not loaded')
    } catch (error) {
      if (replaced) {
        if (previous) writeFileSync(file, previous, { mode: 0o600 })
        else unlinkSync(file)
      }
      if (before.loaded) ctl('bootstrap', target, file)
      throw error
    }
  } finally {
    if (existsSync(temp)) unlinkSync(temp)
  }
}
switch (command) {
  case 'install':
  case 'rollback':
    if (command === 'rollback' && !current) throw Error('No V3.5 job to roll back')
    if (!existsSync(join(root, '.data', 'test.sqlite'))) throw Error('Missing workbench database')
    mkdirSync(dirname(file), { recursive: true })
    if (command === 'install') mkdirSync(dirname(log), { recursive: true, mode: 0o700 })
    install(plist(command === 'rollback'))
    console.log(label, 'scheduled every 15 minutes. Verify two successful polls with --status.')
    break
  case 'remove':
    if (previous) {
      if (before.loaded) ctl('bootout', target + '/' + label)
      unlinkSync(file)
    }
    break
  default:
    throw Error('Expected status, install, rollback or remove')
}
