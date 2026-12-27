import assert from 'node:assert/strict'
import { test } from 'node:test'
import { schema, template, type PayAdjustment } from '../lib/domain'
import { choose, fitModel, random, reserveProbes } from '../lib/engine'
import { probeRate } from '../lib/drift'
import { prepareDay } from '../scripts/pay-replay'

test('cached replay preserves the same ordered draw, selected arm, plan and frozen prices', () => {
  const ids = ['sms', 'email', 'push', 'no_action']
  const policy = schema.parse({
    ...template,
    algorithm: 'thompson',
    event: 'purchase',
    hours: 24,
    features: [],
    actions: ids.map((id) => ({
      id,
      name: id,
      condition: '',
      attributionFrom: id === 'no_action' ? 'decision' : 'delivered',
    })),
    revenue: {
      capCents: 50000,
      costs: [
        { action: 'sms', smsCents: 6, channelCents: 8, couponCents: 1400, giftCents: 450 },
        { action: 'email', channelCents: 4, couponCents: 350 },
        { action: 'push', channelCents: 2, giftCents: 25, giftOn: 'contact' },
      ],
      payGuard: {
        referenceBps: 1600,
        maxDropBps: 100,
        autoCorrect: true,
        maxCorrectionLossBps: 2000,
        adaptiveCorrectionLimit: true,
      },
    },
  })
  const rows = ids.flatMap((action, i) => {
    const paid = [190, 123, 134, 41][i]
    return [0, 0.06, 0.12].map((value) => ({
      action,
      features: {},
      value,
      weight: value ? paid / 2 : 1000 - paid,
      fold: false,
    }))
  })
  const base = { ...fitModel(policy, rows), id: 'test' }
  const recovery = { action: 'sms', allowance: 0.005, dailyReserve: 0.005, surplusRate: 0.004 }
  const adjustments: (PayAdjustment | undefined)[] = [
    undefined,
    {
      mode: 'tighten',
      discounts: { sms: 0.03 },
      extra: 0.01,
      shock: { action: 'sms', gap: 0.02, overstatement: 0.04 },
    },
    {
      mode: 'release',
      discounts: { sms: 0.025 },
      extra: 0.003,
      recovery,
      recentCost: { lossRate: 0.19, credit: 0.001, targetRate: 0.12 },
    },
  ]
  const rng = random(9209)
  for (const adjustment of adjustments) {
    const model = {
      ...base,
      payCorrection: {
        through: 0,
        expires: 10000,
        n: 5000,
        paid: 800,
        coverage: 1,
        latestRate: 0.16,
        latestFloor: 0.15,
        floor: 0.15,
        status: adjustment?.mode ?? ('stable' as const),
        adjustment,
      },
    }
    const replay = prepareDay(policy, model, 1)
    assert.ok(replay)
    for (let i = 0; i < 160; i++) {
      const seed = Math.floor(rng() * 2 ** 32)
      const ref = reserveProbes(
        policy,
        choose(policy, {}, model, seed, undefined, undefined, 1),
        probeRate,
      )
      const result: Pick<ReturnType<typeof reserveProbes>, 'action' | 'scores' | 'payPlan'> = replay(
        seed,
      )
      assert.deepEqual(result.scores, ref.scores)
      assert.equal(result.action, ref.action)
      assert.deepEqual(result.payPlan, ref.payPlan)
    }
  }
  assert.equal(prepareDay(policy, { ...base, params: {} }, 1), undefined)
  assert.equal(prepareDay({ ...policy, algorithm: 'contextual' }, base, 1), undefined)
})
