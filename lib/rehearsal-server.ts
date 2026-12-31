import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { runReleaseDemo } from './release-demo'

// Don't block live receipt handling with the CPU-heavy, local-only rehearsal.
let pending: Promise<ReturnType<typeof runReleaseDemo>> | undefined
export function rehearse() {
  return (pending ??= promisify(execFile)(
    process.execPath,
    ['--import', 'tsx', 'scripts/evaluate-v370.ts'],
    {
      timeout: 150000,
      maxBuffer: 128 * 1024,
      encoding: 'utf8',
      env: {
        NODE_ENV: 'production',
        PATH: process.env.PATH,
        TA_PROFILE_ENABLED: 'no',
        TA_TEST_ENABLED: 'no',
      },
    },
  )
    .then(({ stdout }) => JSON.parse(stdout))
    .finally(() => {
      pending = undefined
    }))
}
