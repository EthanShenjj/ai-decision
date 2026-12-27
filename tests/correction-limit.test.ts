import assert from 'node:assert/strict'
import { test } from 'node:test'
import { example, day, payGuardSchema, type Score, type Policy, type PayAdjustment } from '../lib/domain'
import { choose, fitModel, reserveProbes, random } from '../lib/engine'
import { optimizeMix, paySummary } from '../lib/pay-guard'
import { localPlan } from '../lib/agent/local'
import { requestedGuard, verifyPlan } from '../lib/agent/rules'
import { webhook, bindBatch, computeBatch } from '../lib/service'
import { setup, policy, start } from './payment-fixture'

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-8, a + ' != ' + b)
const fixed = { referenceBps: 1600, maxDropBps: 100, autoCorrect: true }
const cap = (maxCorrectionLossBps: number) => ({ ...fixed, maxCorrectionLossBps })
const signal: PayAdjustment = { mode: 'tighten', extra: 0.02, discounts: {} }
const arm = (id: string, payRate: number, netCents: number, draw: number): Score => ({
  id,
  payRate,
  netCents,
  draw,
  mean: netCents / 10000,
})
const pair = [arm('email', 0.1, 300, 3), arm('sms', 0.2, 100, 2)]

test('loss cap is opt-in, needs active correction and accepts whole basis points including zero', () => {
  for (const n of [0, 1, 250, 10000]) assert.ok(payGuardSchema.safeParse(cap(n)).success)
  for (const n of [-1, 1.45, 10001, Infinity]) assert.ok(!payGuardSchema.safeParse(cap(n)).success)
  assert.ok(!payGuardSchema.safeParse({ ...cap(100), autoCorrect: false }).success)
  assert.ok(!payGuardSchema.safeParse({ maxDropBps: 0, maxCorrectionLossBps: 1 }).success)
  assert.deepEqual(optimizeMix(pair, 'email', cap(0), 0.2), optimizeMix(pair, 'email', fixed, 0.2))
  const old = optimizeMix(pair, 'email', fixed, 0.2, 0, signal)
  assert.equal(old.payPlan.lossLimit, undefined)
  const loose = optimizeMix(pair, 'email', cap(2000), 0.2, 0, signal)
  const { lossLimit, ...plan } = loose.payPlan
  assert.equal(lossLimit?.status, 'within')
  assert.deepEqual(plan, old.payPlan)
  assert.equal(loose.action, old.action)
})

test('same-draw V2.0.2 baseline prices only the incremental correction, with probes included', () => {
  for (const probe of [0, 0.02, 0.08]) {
    const limited = optimizeMix(pair, 'email', cap(500), 0.3, probe, signal)
    const p = limited.payPlan
    const a = p.lossLimit!
    near(a.baselineNetCents, 200)
    near(a.minimumNetCents, 190)
    near(a.unlimitedNetCents, 160)
    near(a.planNetCents, 190)
    near(a.requestedRate, 0.17)
    near(p.floorRate, 0.15)
    near(p.planRate, 0.155)
    near(p.mix[0].share * (1 - probe) + probe / 2, 0.55)
    assert.equal(a.status, 'reduced')
    assert.ok(!p.infeasible)
    const zero = optimizeMix(pair, 'email', cap(0), 0.3, probe, signal).payPlan
    near(zero.planRate, 0.15)
    near(zero.lossLimit!.planNetCents, 200)
  }
})

test('a cheaper feasible channel can preserve the entire correction at zero loss', () => {
  const rows = [...pair, arm('push', 0.17, 240, 0)]
  const before = optimizeMix(rows, 'email', fixed, 0.5, 0, signal)
  const p = optimizeMix(rows, 'email', cap(0), 0.5, 0, signal).payPlan
  assert.ok(!before.payPlan.mix.some((x) => x.id === 'push'))
  assert.equal(p.lossLimit?.status, 'substitute')
  assert.deepEqual(p.mix, [{ id: 'push', share: 1 }])
  near(p.planRate, 0.17)
  near(p.lossLimit!.planNetCents, 240)
  assert.ok(!p.infeasible)
})

test('zero and negative net baselines cannot be made worse even with a 100% cap', () => {
  for (const n of [0, -40]) {
    const scores = [arm('email', 0.1, n + 100, 4), arm('sms', 0.2, n - 100, 2)]
    const p = optimizeMix(scores, 'email', cap(10000), 0.2, 0, signal).payPlan
    near(p.lossLimit!.minimumNetCents, n)
    near(p.lossLimit!.planNetCents, n)
    near(p.planRate, 0.15)
  }
})

test('a binding cap exposes an unattainable original floor, and the forecast is separate from realized payments', (t) => {
  const { launch, decide, read } = setup(t)
  const p = strategy()
  const b = launch(p)
  decide(b, 'a')
  const d = read(b, 'a')
  const a = optimizeMix(pair, 'email', { ...cap(0), referenceBps: undefined, maxDropBps: 500 }, 0.5, 0, {
    ...signal,
    discounts: { sms: 0.02 },
  })
  const plan = a.payPlan
  near(plan.floorRate, 0.15)
  near(plan.planRate, 0.14)
  assert.ok(plan.infeasible)
  const m = paySummary(cap(0), [{ ...d, eval: { ...d.eval, ...a } }])
  assert.equal(m.limitedBelowFloor, 1)
  assert.equal(m.reduced, 1)
  assert.equal(m.pending, 1)
  assert.equal(m.actual, null)
  near(m.estimatedLossCents, 0)
  near(m.retainedCents, 75)
})

test('if full protection is unaffordable, no feasible point on a three-arm grid pays more often', () => {
  const rng = random(204)
  let reduced = 0
  for (let i = 0; i < 80; i++) {
    const rows = pair.concat(arm('other', 0.06 + rng() * 0.15, 50 + rng() * 250, rng() * 2))
    const adj = { ...signal, discounts: { sms: 0.01 * rng(), email: 0.01 * rng() } }
    const probe = 0.08
    const p = optimizeMix(rows, 'email', cap(i * 23), rng(), probe, adj).payPlan
    const a = p.lossLimit!
    const weighted = (value: (s: Score) => number) =>
      (probe * rows.reduce((v, s) => v + value(s), 0)) / 3 +
      (1 - probe) * p.mix.reduce((v, x) => v + x.share * value(rows.find((s) => s.id === x.id)!), 0)
    const rates = rows.map(
      (s) =>
        s.payRate! - (s.id === 'other' ? 0 : s.id === 'sms' ? adj.discounts.sms : adj.discounts.email),
    )
    near(
      weighted((s) => s.netCents!),
      a.planNetCents,
    )
    near(
      weighted((s) => rates[rows.indexOf(s)]),
      p.planRate,
    )
    assert.ok(a.planNetCents >= a.minimumNetCents - 1e-8)
    if (a.status !== 'reduced') {
      assert.ok(p.planRate >= a.requestedRate - 1e-9)
      continue
    }
    reduced++
    for (let x = 0; x <= 50; x++)
      for (let y = 0; y <= 50 - x; y++) {
        const shares = [x, y, 50 - x - y].map((v) => (v / 50) * (1 - probe) + probe / 3)
        const net = shares.reduce((sum, v, j) => sum + v * rows[j].netCents!, 0)
        if (net < a.minimumNetCents - 1e-8) continue
        assert.ok(p.planRate + 1e-9 >= shares.reduce((sum, v, j) => sum + v * rates[j], 0))
      }
  }
  assert.ok(reduced > 0)
})

function strategy(): Policy {
  return {
    ...policy(),
    revenue: {
      capCents: 10000,
      costs: [
        { action: 'email', channelCents: 3, couponCents: 20, giftCents: 50, giftOn: 'contact' },
        { action: 'webhook', smsCents: 6, giftCents: 200, giftOn: 'payment' },
      ],
      payGuard: cap(500),
    },
  }
}
function snapshot(p: Policy) {
  const rows = p.actions.flatMap((a) =>
    [0, a.id === 'email' ? 0.2 : 0.75].map((value) => {
      const rate = a.id === 'email' ? 0.23 : a.id === 'webhook' ? 0.12 : 0.02
      return {
        action: a.id,
        features: example(p),
        value,
        fold: false,
        weight: 10000 * (value ? rate : 1 - rate),
      }
    }),
  )
  return {
    ...fitModel(p, rows),
    paidCosts: { email: { couponCents: 60 }, webhook: { giftCents: 90 } },
    payCorrection: {
      n: 1000,
      paid: 100,
      through: start - day,
      expires: start + day,
      latestRate: 0.1,
      latestFloor: 0.15,
      coverage: 1,
      status: 'tighten' as const,
      floor: 0.15,
      adjustment: { ...signal, discounts: { email: 0.04, webhook: 0.01 } },
    },
  }
}

test('same calibrated payment and subsidy rates price both plans without altering raw scores, probes or eligibility', () => {
  const p = strategy()
  const m = { id: 'M001', ...snapshot(p) }
  const e = choose(p, example(p), m, 55, undefined, undefined, start)
  const email = e.scores.find((x) => x.id === 'email')!,
    webhook = e.scores.find((x) => x.id === 'webhook')!
  near(email.correctionNetCents!, (email.payRate! - 0.04) * (email.payerCents! - 60) - 53)
  near(webhook.correctionNetCents!, (webhook.payRate! - 0.01) * (webhook.payerCents! - 90) - 6)
  const original = choose(p, example(p), m, 55, undefined, undefined, start + day)
  assert.equal(original.payPlan?.lossLimit, undefined)
  assert.deepEqual(
    original.scores,
    e.scores.map(({ correctionNetCents, ...s }) => s),
  )
  const reserved = reserveProbes(p, e, 0.08)
  const a = reserved.payPlan!.lossLimit!
  assert.equal(a.status, 'reduced')
  near(a.planNetCents, a.minimumNetCents)
  assert.ok(a.planNetCents > a.unlimitedNetCents)
  assert.equal(reserved.payPlan!.probeRate, 0.08)
  const reference = reserveProbes(p, original, 0.08).payPlan!
  const net = (id: string) => {
    const r = e.scores.find((x) => x.id === id)!
    return r.correctionNetCents ?? r.netCents!
  }
  near(
    a.baselineNetCents,
    0.92 * reference.mix.reduce((v, x) => v + x.share * net(x.id), 0) +
      (0.08 * e.scores.reduce((v, x) => v + net(x.id), 0)) / e.scores.length,
  )
  const limited = choose(p, { ...example(p), email_allowed: false }, m, 55, undefined, undefined, start)
  assert.ok(!limited.payPlan?.mix.some((x) => x.id === 'email'))
  assert.equal(choose(p, example(p), { id: 'cold', params: {} }, 55).payPlan, undefined)
})

for (const controller of ['fixed', 'dynamic', 'shock', 'recovered', 'controlled', 'recent'] as const) {
  const adaptive = controller !== 'fixed'
  const accelerated = controller === 'shock'
  const short = controller === 'recent'
  const controlled = controller === 'controlled' || short
  const recovered = controller === 'recovered' || controlled
  test(
    'Hermes retries and batch activations keep the selected route and ' + controller + ' loss audit',
    async (t) => {
      const { s, launch, read } = setup(t)
      for (const mode of ['realtime', 'batch'] as const) {
        const p = { ...strategy(), mode, run: mode === 'batch' ? 'R02' : 'R01' }
        if (adaptive) p.revenue!.payGuard = { ...cap(2000), adaptiveCorrectionLimit: true }
        const b = launch(p)
        const model = { ...s.model(b.id), ...snapshot(p), id: 'M001' }
        if (adaptive)
          model.payCorrection.adjustment.discounts = { email: accelerated ? 0.03 : 0, webhook: 0 }
        if (recovered) {
          Object.assign(model.payCorrection, { status: 'release', latestRate: 0.16 })
          Object.assign(model.payCorrection.adjustment, {
            mode: 'release',
            extra: controlled ? 0.003 : 0.01,
            ...(controlled && {
              costControl: {
                lossRate: short ? 0.14 : 0.18,
                targetRate: 0.12,
                credit: short ? 0.000875 : 0.0015,
              },
            }),
            ...(short && { recentCost: { lossRate: 0.15, targetRate: 0.12, credit: 0.0025 } }),
            discounts: { email: short ? 0.04 : 0.03, webhook: 0 },
            // The model already reserves about 0.0042. At 0.005 the weekly
            // credit uses all remaining room before the two-day audit runs.
            recovery: {
              action: 'email',
              surplusRate: 0.005,
              allowance: 0.005,
              dailyReserve: short ? 0.007 : 0.005,
            },
          })
        }
        if (accelerated)
          Object.assign(model.payCorrection.adjustment, {
            shock: { action: 'email', gap: 0.02, overstatement: 0.04 },
          })
        s.put('model', model.id, model, b.id)
        const row = { ...example(p), player_key: 'frozen' }
        const batch = mode === 'batch' ? await computeBatch(s, b, [row], 'pre', false) : null
        if (batch) bindBatch(s, b, batch.id, b.version)
        const request = [{ params: { run_id: p.run }, custom_params: row }]
        const response = { return_code: 0, return_message: '', data: { fail_list: [] } }
        assert.deepEqual(await webhook(s, b.id, request), response)
        const first = read(b, row.player_key)
        assert.equal(first.route, p.run + '|' + first.eval.action)
        const limit = first.eval.payPlan!.lossLimit!
        const expectedLimit = accelerated || recovered ? 2000 : adaptive ? 300 : 500
        assert.equal(limit.maxLossBps, expectedLimit)
        assert.equal(limit.adaptive?.shock?.action, accelerated ? 'email' : undefined)
        assert.equal(limit.adaptive?.ceilingBps, adaptive ? 2000 : undefined)
        near(limit.minimumNetCents, limit.baselineNetCents * (1 - expectedLimit / 10000))
        const report = paySummary(p.revenue!.payGuard!, [first])
        assert.equal(report.adaptiveCount, Number(adaptive))
        assert.equal(report.shockCount, Number(accelerated))
        assert.equal(report.savingCount, Number(recovered))
        assert.equal(report.controlCount, Number(controlled))
        assert.equal(report.recentSavingCount, Number(short))
        const recent = limit.adaptive?.recentSaving
        if (short) {
          assert.ok(recent && recent.beforeRate > first.eval.payPlan!.planRate)
          near(report.recentSavedCents, limit.planNetCents - recent.beforeNetCents)
          assert.ok(report.recentSavedCents > 0)
          assert.ok(
            report.controlledCents + report.recentSavedCents <= report.savedAfterRecoveryCents + 1e-8,
          )
        } else assert.equal(report.recentSavedCents, 0)
        if (controlled) {
          const audit = limit.adaptive!.control!
          assert.ok(audit.beforeRate > first.eval.payPlan!.planRate)
          assert.ok(first.eval.payPlan!.planRate >= 0.15 + first.eval.payPlan!.reserve - 1e-9)
          near(
            report.controlledCents,
            (recent?.beforeNetCents ?? limit.planNetCents) - audit.beforeNetCents,
          )
          assert.ok(
            report.controlledCents > 0 && report.controlledCents <= report.savedAfterRecoveryCents,
          )
        }
        if (recovered) {
          const saving = limit.adaptive!.saving!
          assert.equal(saving.action, 'email')
          if (!controlled) assert.ok(first.eval.payPlan!.planRate >= 0.155 - 1e-9)
          assert.ok(limit.planNetCents > saving.beforeNetCents)
          near(report.savedAfterRecoveryCents, limit.planNetCents - saving.beforeNetCents)
        } else assert.equal(report.savedAfterRecoveryCents, 0)
        assert.equal(report.averageLimitBps, adaptive ? expectedLimit : 0)
        assert.ok(limit.planNetCents >= limit.minimumNetCents - 1e-8)
        if (batch) assert.deepEqual(first.eval.payPlan, batch.rows[0].eval?.payPlan)
        s.put('model', 'M002', { ...model, id: 'M002', payCorrection: undefined }, b.id)
        assert.deepEqual(await webhook(s, b.id, request), response)
        assert.deepEqual(read(b, row.player_key), first)
      }
    },
  )
}

test('Agent distinguishes relative net loss from paid-rate points and can clear just the cap', () => {
  const text =
    '优化净收益，基准付费率16%，付费率最多下降1个百分点，纠偏净收益损失上限5%，短信每条5分，邮件渠道费2分'
  const a = localPlan(text)
  assert.ok('plan' in a)
  assert.deepEqual(a.config.revenue?.payGuard, cap(500))
  assert.equal(verifyPlan(a.plan, text), undefined)
  assert.ok(verifyPlan(a.plan, text.replace('5%', '8%')))
  const b = localPlan('纠偏成本上限改为0.25％', a.plan)
  assert.ok('plan' in b)
  assert.deepEqual(b.config.revenue?.payGuard, cap(25))
  assert.deepEqual(b.config.revenue?.costs, a.config.revenue?.costs)
  assert.deepEqual(requestedGuard('调整付费率降幅为0.5个百分点', cap(500)), {
    ...cap(500),
    maxDropBps: 50,
  })
  assert.deepEqual(requestedGuard('净收益损失不超过 0%', fixed), cap(0))
  assert.deepEqual(requestedGuard('取消纠偏净收益损失上限', cap(100)), fixed)
  assert.deepEqual(requestedGuard('关闭自动纠偏', cap(100)), { ...fixed, autoCorrect: false })
  for (const value of ['-1%', '0.123%', '101%', '10元', '3个百分点', '5'])
    assert.equal(typeof requestedGuard('纠偏净收益损失上限' + value, fixed), 'string')
})
