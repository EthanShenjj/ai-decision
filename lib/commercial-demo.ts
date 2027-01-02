import { demo44 } from './demo44'
import { fixtureManual } from './baseline41'
import { Store } from './store'
import { commercialCoffeebarExperiment } from './coffeebar-v310'
import { journeyDefaults, autopilotDefaults, check, type Binding, example } from './domain'
import { launch, simulateDay } from './release-demo'
import { sequenceDefaults } from './domain'
import { runCycle, candidateDraft, importClicks } from './commercial-cycle'
import { buildExperimentReport } from './experiment-report'
import { scoreValue } from './value-model'

class CommercialSandbox extends Store {
  sequence = 0
  override bindingId() {
    return 'B40Sandbox' + String(++this.sequence).padStart(7, '0')
  }
}

export function demoProgram() {
  const p = commercialCoffeebarExperiment('discovery40')
  p.source = p.property = p.id = 'sandbox400'
  p.population = p.run
  p.hours = 12
  p.validHours = 72
  const e = p.experiment!
  Object.assign(e, { ai: 50, manual: 25, holdout: 25, economics: { sendCostCents: 5, aiCostCents: 3 } })
  e.confirmation!.refundHours = 6
  e.coldStart!.explorePercent = 50
  Object.assign(e.optimization!, { users: 4800, ratePercent: 20 })
  Object.assign(e.optimization!.autonomy!, { openUsers: 2400, openCents: 240000, unitCents: 100 })
  const cfg = e.optimization!.intelligence!.program!
  cfg.manualReference = 'synthetic baseline'
  Object.assign(cfg.bank[0], { manualCount: 100 })
  Object.assign(cfg.bank[1], { content: 'benefits', incentive: 'voucher', stock: 2000 })
  Object.assign(cfg.bank[2], { channel: 'push', content: 'benefits' })
  return p
}
export function commercialDemo(
  inspect?: (s: Store, pilot: Binding, confirmed: Binding) => void,
  adaptive = false,
  v42 = false,
  v43 = false,
  v44 = false,
) {
  const s = new CommercialSandbox('simulation', ':memory:')
  try {
    s.put('clock', 'time', Date.UTC(2026, 0, 1))
    const p = demoProgram()
    if (v42 || v43) {
      adaptive = true
      p.experiment!.optimization!.intelligence!.program!.autopilot = {
        ...autopilotDefaults,
        hours: [8],
        ...(v43 && {
          journey: { ...journeyDefaults, ...(v44 && { sequence: { ...sequenceDefaults } }) },
        }),
      }
    }
    if (adaptive) p.experiment!.optimization!.intelligence!.program!.adaptive = true
    const b = launch(s, p)
    const people = (run: string, tag: string, n: number) =>
      Array.from({ length: n }, (_, i) => ({
        player_key: run + '_' + tag + '_' + i,
        action_id: i % 11 === 0 ? 'no_action' : i % 7 === 0 ? 'member' : 'normal',
      }))
    const batches = [1600, 1200, 2000]
    if (adaptive)
      fixtureManual(
        s,
        b,
        batches.flatMap((n, i) => people(p.run, 'train' + i, n)),
      )
    for (const [i, n] of batches.entries()) simulateDay(s, b, 'train' + i, n, 2)
    const cycle = s.tx(() => runCycle(s, b.id))
    const model = s.model(b.id),
      layer = Object.values(model.valueModel!.strata)[0]
    check(cycle.candidate, 'DEMO_CANDIDATE', layer.reasons.join(','))
    const next = s.tx(() => candidateDraft(s, b, cycle.candidate!.version))
    const scores = [15, 85].map(
      (member_progress) =>
        scoreValue(p, layer, { ...example(p), member_progress, login_count_30d: 1 }, 'normal')
          .recommended,
    )
    const pilot = buildExperimentReport(s, b)
    const probes = s.all('decision', b.id).filter((x) => x.eval.adaptiveLearning?.probe)
    const by = (sampler: string) =>
      probes.filter((d) => d.eval.adaptiveLearning?.sampler === sampler).length
    // Real candidate run IDs include a random decision manifest. Keep only the
    // in-memory fixture's second assignment salt fixed for repeatable comparisons.
    next.run = 'confirm40'
    next.population = 'parallel_' + next.run
    next.validHours = 168
    Object.assign(next.experiment!.confirmation!, {
      baselineReference: 'synthetic',
      commercial: {
        sdCents: 100,
        manualGapCents: 80,
        holdoutGapCents: 80,
        manualMarginCents: 0,
        holdoutMarginCents: 0,
      },
    })
    const c = launch(s, next)
    if (adaptive) fixtureManual(s, c, people(next.run, 'verify', 1400))
    simulateDay(s, c, 'verify', 1400, 2)
    const clicked = s
      .all('decision', c.id)
      .filter((d) => d.hermes?.message)
      .slice(0, 30)
    s.tx(() =>
      importClicks(s, c, {
        run_id: next.run,
        complete_through: new Date(s.now()).toISOString(),
        clicks: clicked.map((d, i) => ({
          event_id: 'click' + i,
          player_key: d.player,
          decision_id: d.id,
          message_id: d.hermes!.message,
          occurred_at: new Date(d.at + 120000).toISOString(),
        })),
      }),
    )
    s.put('clock', 'time', c.end)
    s.tx(() => runCycle(s, c.id))
    const result = buildExperimentReport(s, c)
    check(
      result.confirmation?.status === 'positive' && !result.center!.approved,
      'DEMO_CONFIRMATION_FAILED',
    )
    inspect?.(s, b, c)
    return {
      source: 'synthetic' as const,
      ...(v44 && { trial44: demo44(demoProgram()) }),
      ...(adaptive && {
        tiers: [...new Set(probes.map((d) => d.eval.adaptiveLearning?.tier))],
        blend: layer.blend,
      }),
      assigned: pilot.assigned,
      probes: probes.length,
      manual: by('manual_prior'),
      joint: by('joint'),
      scores,
      passed: layer.passed,
      offline: layer.offline?.n,
      confirmation: result.confirmation.status,
      center: result.center!,
    }
  } finally {
    s.db.close()
  }
}
