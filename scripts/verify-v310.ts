import { inventory43 } from '../lib/channels43'
import { discoverFlow } from '../lib/commercial-flow'
import { buildExperimentReport } from '../lib/experiment-report'
import { check, DomainError, example } from '../lib/domain'
import { coffeebarRelease } from '../lib/coffeebar-v310'
import { checkHermesHistory } from '../lib/hermes-history'
import { demoReplay1772, referenceReplay1772 } from '../lib/coffeebar-replay'
import { projectStatus, syncCoffeebar } from '../lib/coffeebar-sync'
import { prepare, publish, save } from '../lib/service'
import { Store } from '../lib/store'
import { profileAccounts } from '../lib/ta-profile'

const v44 = process.argv.includes('--v440')
const v43 = v44 || process.argv.includes('--v430')
const v42 = v43 || process.argv.includes('--v420')
const v41 = v42 || process.argv.includes('--v410')
const commercial = v41 || process.argv.includes('--v400')
const intelligence = commercial || process.argv.includes('--intelligence')
const autonomy = intelligence || process.argv.includes('--autonomy')
const optimization = autonomy || process.argv.includes('--optimization')
const learning = optimization || process.argv.includes('--learning')
const confirmation = learning || process.argv.includes('--confirmation')
const uplift = confirmation || process.argv.includes('--uplift')
const verified = uplift || process.argv.includes('--verified')
const adaptive = verified || process.argv.includes('--adaptive')
const release = coffeebarRelease({
  v42,
  v43,
  v44,
  v41,
  commercial,
  intelligence,
  autonomy,
  optimization,
  learning,
  confirmation,
  uplift,
  verified,
  adaptive,
})
async function main() {
  process.loadEnvFile('.env.local')
  // Only queries, local preflights and anonymous in-memory simulations. No receiver.
  process.env.TA_PROFILE_ENABLED = 'no'
  process.env.TA_TEST_ENABLED = 'no'
  if (process.argv.includes('--reference')) {
    console.log(
      JSON.stringify({
        source: '1772-aggregate-no-send',
        ...(await referenceReplay1772(
          undefined,
          adaptive,
          adaptive,
          verified,
          uplift,
          confirmation,
          learning,
          optimization,
          autonomy,
          intelligence,
          commercial,
          v41,
          v42,
          v43,
          v44,
        )),
      }),
    )
    return
  }
  const accounts = profileAccounts()
  check(accounts.size && [...accounts].every((id) => id.startsWith('demo-')), 'TA_ACCOUNT_DENIED')
  const s = new Store('test', ':memory:')
  try {
    const p = release.create()
    const b = publish(s, p.id, save(s, p, 0).revision, example(p))
    const result = await syncCoffeebar(s)
    check(result && !result.error, result?.error || 'TA_FEATURE_FAILED')
    const state = projectStatus(s, b)
    check(state && state.fresh === accounts.size, 'TA_FEATURE_INCOMPLETE')
    let profiles = 0
    for (const player_key of accounts) {
      const job = prepare(
        s,
        b.id,
        {
          params: { run_id: p.run },
          custom_params: { player_key, menu_allowed: true, member_allowed: true, cart_allowed: true },
        },
        1,
        'preflight',
        true,
      )
      check(
        !job.item.error && job.d && job.d.eval.features.login_count_30d != null,
        'TA_FEATURE_PREFLIGHT',
      )
      if (job.d.eval.features.member_progress != null) profiles++
    }
    check(!s.all('decision').length, 'PREFLIGHT_WRITTEN')
    console.log(
      JSON.stringify({
        source: '1772-current-preflight',
        ...(v43 && { channels: (await inventory43()).summary }),
        ...(commercial && { flow: await discoverFlow(b), center: buildExperimentReport(s, b).center }),
        ...(autonomy && { readiness: buildExperimentReport(s, b).autonomy }),
        authorized: state.allowed,
        fresh: state.fresh,
        profiles,
        active: state.active,
        ...(learning && {
          run: p.run,
          assigned: s.all('decision', b.id).length,
          receiver: state.receiver,
          feedbackConfigured: state.feedbackConfigured,
          execution: state.execution,
        }),
      }),
    )
  } finally {
    s.db.close()
  }
  if (verified) {
    console.log(JSON.stringify({ source: '1772-hermes-read-only', ...(await checkHermesHistory()) }))
    if (!uplift) return
  }
  console.log(
    JSON.stringify({
      source: '1772-demo-no-send',
      ...(await demoReplay1772(
        undefined,
        adaptive,
        verified,
        uplift,
        confirmation,
        learning,
        optimization,
        autonomy,
        intelligence,
        commercial,
        v41,
        v42,
        v43,
        v44,
      )),
    }),
  )
}
main().catch((e) => {
  console.error(e instanceof DomainError ? e.code : 'VERIFY_' + release.version + '_FAILED')
  process.exitCode = 1
})
