import { check, DomainError, example } from '../lib/domain'
import {
  adaptiveCoffeebarExperiment,
  coffeebarExperiment,
  verifiedCoffeebarExperiment,
} from '../lib/coffeebar-v310'
import { checkHermesHistory } from '../lib/hermes-history'
import { demoReplay1772, referenceReplay1772 } from '../lib/coffeebar-replay'
import { projectStatus, syncCoffeebar } from '../lib/coffeebar-sync'
import { prepare, publish, save } from '../lib/service'
import { Store } from '../lib/store'
import { profileAccounts } from '../lib/ta-profile'

const verified = process.argv.includes('--verified')
const adaptive = verified || process.argv.includes('--adaptive')
async function main() {
  process.loadEnvFile('.env.local')
  // Only queries, local preflights and anonymous in-memory simulations. No receiver.
  process.env.TA_PROFILE_ENABLED = 'no'
  process.env.TA_TEST_ENABLED = 'no'
  if (process.argv.includes('--reference')) {
    console.log(
      JSON.stringify({
        source: '1772-aggregate-no-send',
        ...(await referenceReplay1772(undefined, adaptive, adaptive, verified)),
      }),
    )
    return
  }
  const accounts = profileAccounts()
  check(accounts.size && [...accounts].every((id) => id.startsWith('demo-')), 'TA_ACCOUNT_DENIED')
  const s = new Store('test', ':memory:')
  try {
    const p = verified
      ? verifiedCoffeebarExperiment()
      : adaptive
        ? adaptiveCoffeebarExperiment()
        : coffeebarExperiment()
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
        authorized: state.allowed,
        fresh: state.fresh,
        profiles,
        active: state.active,
      }),
    )
  } finally {
    s.db.close()
  }
  if (verified) {
    console.log(JSON.stringify({ source: '1772-hermes-read-only', ...(await checkHermesHistory()) }))
    return
  }
  console.log(
    JSON.stringify({ source: '1772-demo-no-send', ...(await demoReplay1772(undefined, adaptive)) }),
  )
}
main().catch((e) => {
  console.error(
    e instanceof DomainError
      ? e.code
      : verified
        ? 'VERIFY_V330_FAILED'
        : adaptive
          ? 'VERIFY_V320_FAILED'
          : 'VERIFY_V310_FAILED',
  )
  process.exitCode = 1
})
