import { resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import { Store } from '../lib/store'
import { check, DomainError } from '../lib/domain'
import { buildExperimentReport } from '../lib/experiment-report'
import { discoverFlow, syncFlow } from '../lib/commercial-flow'
import { provision42, activate42 } from '../lib/hermes42'
import { permit42, recordPermit42 } from '../lib/permit42'
import { flowMap } from '../lib/hermes-reconciliation'
import { isCoffeebarExperiment } from '../lib/coffeebar-v310'

async function main() {
  process.umask(0o077)
  process.loadEnvFile('.env.local')
  process.env.DECISION_DIR = resolve(process.env.DECISION_DIR || '.data/v420-1772')
  const s = new Store('test')
  const [op = 'status', value, authorization] = process.argv.slice(2)
  try {
    const b = s
      .all('binding')
      .find(
        (x) =>
          isCoffeebarExperiment(x.config) &&
          x.config.experiment?.optimization?.intelligence?.program?.autopilot &&
          x.config.run === (process.env.V420_RUN || 'CB0682_V42_R01'),
      )
    check(
      b && !b.config.experiment?.optimization?.intelligence?.program?.autopilot?.journey,
      'V420_BINDING',
    )
    const live = () => s.get('binding', b.id)!
    const status = () => {
      const report = buildExperimentReport(s, live())
      return {
        run: b.config.run,
        ...permit42(s, b),
        blocked: report.autonomy!.checks.filter((c) => c.stage === '入组' && !c.ok).map((c) => c.name),
      }
    }
    if (op === 'status') return status()
    if (op === 'stop') return s.tx(() => recordPermit42(s, live(), permit42(s, b).hash, 'off'))
    if (op === 'plan' || op === 'create') {
      check(value && (op === 'plan' || authorization), 'V420_MATERIAL_REQUIRED')
      const raw = JSON.parse(await readFile(value, 'utf8'))
      if (op === 'create') check(!(await discoverFlow(b)).matched, 'V420_ALREADY_EXISTS')
      return await provision42(s, b, raw, op === 'create' ? authorization : undefined)
    }
    check(op === 'start' && value, 'V420_EXPLICIT_START_REQUIRED')
    const f = await syncFlow(s, b)
    const review = s.tx(status)
    check(
      'remote' in f &&
        f.remote &&
        f.fingerprint === review.fingerprint &&
        review.bound &&
        value === review.hash,
      'V420_STALE_REVIEW',
    )
    check(!review.blocked.some((k) => k !== '执行授权'), 'V420_INTAKE_BLOCKED')
    const uuid = flowMap(s, b, false).flowUuid
    s.tx(() => recordPermit42(s, live(), value, 'starting'))
    // Only the authorized CLI can request platform approval/resumption.
    // On an ambiguous response remain closed until operator reconciliation.
    await activate42(uuid, f.remote)
    await syncFlow(s, b)
    return s.tx(() => {
      check(!status().blocked.some((k) => k !== '执行授权'), 'V420_INTAKE_BLOCKED')
      return recordPermit42(s, live(), value, 'armed')
    })
  } finally {
    s.db.close()
  }
}
main()
  .then((result) => console.log(JSON.stringify(result)))
  .catch((e) => {
    console.error(e instanceof DomainError ? e.code : 'V420_OPERATION_FAILED')
    process.exitCode = 1
  })
