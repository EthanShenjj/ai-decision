import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'

const fallback = join(homedir(), '.nvm/versions/node/v22.22.3/bin/node')
const [major, minor] = process.versions.node.split('.').map(Number)
const node = major < 22 || (major === 22 && minor < 13) ? fallback : process.execPath
if (!existsSync(node)) throw Error('需要 Node.js 22.13+，请运行 nvm use')
const [cmd, ...args] = process.argv.slice(2)
const result = spawnSync(
  node,
  cmd === 'tsx' ? ['--import', 'tsx', ...args] : ['node_modules/.bin/' + cmd, ...args],
  { stdio: 'inherit' },
)
if (result.error) throw result.error
process.exitCode = result.status ?? 1
