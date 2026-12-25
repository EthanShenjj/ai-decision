import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'darwin') throw Error('This scheduler requires macOS')
const label = 'local.ai-decision.login-1772'
const target = 'gui/' + process.getuid()
const file = join(homedir(), 'Library/LaunchAgents', label + '.plist')
const root = dirname(dirname(fileURLToPath(import.meta.url)))
const log = join(root, '.data', 'login-1772.log')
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
const content = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>WorkingDirectory</key><string>${esc(root)}</string>
<key>ProgramArguments</key><array><string>${esc(exe)}</string><string>--import</string><string>tsx</string><string>scripts/login-1772.ts</string></array>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${esc(path)}</string></dict>
<key>RunAtLoad</key><true/>
<key>StartInterval</key><integer>900</integer>
<key>StandardOutPath</key><string>${esc(log)}</string>
<key>StandardErrorPath</key><string>${esc(log)}</string>
</dict></plist>
`
const loaded = () =>
  spawnSync('/bin/launchctl', ['print', target + '/' + label], { stdio: 'ignore' }).status === 0
if (existsSync(file) && readFileSync(file, 'utf8') !== content)
  throw Error('Existing job differs. Inspect ' + file)
const ctl = (...args) => execFileSync('/bin/launchctl', args, { stdio: 'inherit' })
switch (process.argv[2]) {
  case 'install':
    if (!existsSync(join(root, '.data', 'test.sqlite'))) throw Error('Missing workbench database')
    mkdirSync(dirname(file), { recursive: true })
    if (!existsSync(file)) writeFileSync(file, content, { mode: 0o600, flag: 'wx' })
    execFileSync('/usr/bin/plutil', ['-lint', file])
    if (!loaded()) ctl('bootstrap', target, file)
    if (!loaded()) throw Error('Agent not loaded')
    console.log(label, 'scheduled every 15 minutes')
    break
  case 'remove':
    if (existsSync(file)) {
      if (loaded()) ctl('bootout', target + '/' + label)
      unlinkSync(file)
    }
    break
  default:
    throw Error('Expected install or remove')
}
