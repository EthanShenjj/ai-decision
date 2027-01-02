import { resolve } from 'node:path'
import { check, DomainError, example } from '../lib/domain'
import { Store } from '../lib/store'
import { projectStatus, syncCoffeebar } from '../lib/coffeebar-sync'
import { isCoffeebarExperiment, coffeebarRelease } from '../lib/coffeebar-v310'
import { profileAccounts } from '../lib/ta-profile'
import { publish, save } from '../lib/service'

// Only create an isolated workbench binding, never retire an existing campaign.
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
async function setup() {
  process.umask(0o077)
  process.loadEnvFile('.env.local')
  const p = release.create()
  process.env.DECISION_DIR = resolve('.data', release.version.toLowerCase() + '-1772')
  process.env.TA_PROFILE_ENABLED = 'no'
  process.env.TA_TEST_ENABLED = 'no'
  process.env.TA_PROFILE_RUN = p.run
  const accounts = profileAccounts()
  check(accounts.size > 0 && [...accounts].every((id) => id.startsWith('demo-')), 'TA_ACCOUNT_DENIED')
  const s = new Store('test')
  try {
    const b = s.tx(() => {
      const bindings = s.all('binding')
      if (bindings.length) {
        const found = bindings.find((v) => v.config.run === p.run)
        check(
          found &&
            isCoffeebarExperiment(found.config) &&
            found.end > s.now() &&
            !found.paused &&
            found.config.experiment?.adaptiveLearning?.objective ===
              p.experiment?.adaptiveLearning?.objective &&
            !!found.config.experiment?.optimization?.intelligence?.program?.autopilot?.journey
              ?.sequence === v44 &&
            !!found.config.experiment?.optimization?.intelligence?.program?.autopilot?.journey === v43 &&
            !!found.config.experiment?.optimization?.intelligence?.program?.autopilot === v42 &&
            !!found.config.experiment?.optimization?.intelligence?.program?.adaptive === v41 &&
            !!found.config.experiment?.optimization?.intelligence?.program === commercial &&
            !!found.config.experiment?.optimization?.intelligence === intelligence &&
            !!found.config.experiment?.optimization?.autonomy === autonomy &&
            !!found.config.experiment?.optimization === optimization &&
            (!learning || found.config.experiment?.confirmation?.mode === 'pilot') &&
            !!found.config.experiment?.confirmation === confirmation &&
            !!found.config.experiment?.uplift === uplift &&
            !!found.config.experiment?.verification === verified &&
            !!found.config.experiment?.coldStart?.adaptive === adaptive,
          release.version + '_BINDING_CONFLICT',
        )
        return found
      }
      return publish(s, p.id, save(s, p, 0).revision, example(p))
    })
    const result = await syncCoffeebar(s)
    check(result && !result.error, result?.error || 'TA_SYNC_FAILED')
    console.log(
      JSON.stringify({
        binding: b.id,
        run: p.run,
        project: projectStatus(s, b),
        feedback: result,
        receiver: false,
      }),
    )
  } finally {
    s.db.close()
  }
}
setup().catch((e) => {
  console.error(e instanceof DomainError ? e.code : release.version + '_SETUP_FAILED')
  process.exitCode = 1
})
