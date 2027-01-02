import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { commercialDemo } from './commercial-demo'
import type { runIntelligenceDemo } from './intelligence-demo'
import type { runReleaseDemo } from './release-demo'
import type { runAutonomyDemo } from './autonomy-demo'

// Don't block live receipt handling with the CPU-heavy, local-only rehearsal.
type Result =
  | ReturnType<typeof commercialDemo>
  | ReturnType<typeof runIntelligenceDemo>
  | ReturnType<typeof runReleaseDemo>
  | ReturnType<typeof runAutonomyDemo>
const pending: Partial<
  Record<'v370' | 'v380' | 'v390' | 'v400' | 'v410' | 'v420' | 'v430' | 'v440', Promise<Result>>
> = {}
export function rehearse(
  version: 'v370' | 'v380' | 'v390' | 'v400' | 'v410' | 'v420' | 'v430' | 'v440' = 'v370',
) {
  return (pending[version] ??= promisify(execFile)(
    process.execPath,
    [
      '--import',
      'tsx',
      version === 'v440'
        ? 'scripts/evaluate-v440.ts'
        : version === 'v430'
          ? 'scripts/evaluate-v430.ts'
          : version === 'v420'
            ? 'scripts/evaluate-v420.ts'
            : version === 'v410'
              ? 'scripts/evaluate-v410.ts'
              : version === 'v400'
                ? 'scripts/evaluate-v400.ts'
                : version === 'v390'
                  ? 'scripts/evaluate-v390.ts'
                  : version === 'v380'
                    ? 'scripts/evaluate-v380.ts'
                    : 'scripts/evaluate-v370.ts',
    ],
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
      delete pending[version]
    }))
}
