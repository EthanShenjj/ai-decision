import type { Policy, Program } from './domain'
import { learningCapacity } from './intelligent-plan'
import { supplyPlan } from './exploration'

type Settings = NonNullable<Program['autopilot']>
type Option = { action: string; value: number; utility?: number }
export function decide42(
  cfg: Settings,
  options: Option[],
  manual: string,
  fee: number,
  errors: Record<string, number>,
  conversion: boolean,
  minimum: number,
) {
  const baseline = options.find((v) => v.action === manual)!
  const silent = options.find((v) => v.action === 'no_action')!
  const penalty = (v: Option) => (conversion || v === silent ? 0 : cfg.fatigueCents)
  const net = (v: Option) => v.value - penalty(v)
  const margin = conversion ? minimum : cfg.minGainCents
  // Pairwise calibration RMSE is a risk penalty, not a confidence interval.
  const lower = (v: Option, r: Option) =>
    net(v) -
    net(r) -
    fee -
    (v === r ? 0 : cfg.caution * Math.hypot(errors[v.action] ?? 0, errors[r.action] ?? 0))
  const eligible = options.filter(
    (v) =>
      v !== silent &&
      v !== baseline &&
      lower(v, baseline) > 0 &&
      lower(v, baseline) >= margin &&
      lower(v, silent) > 0 &&
      lower(v, silent) >= margin,
  )
  const rank = (v: Option) => (v.utility ?? v.value) - penalty(v)
  const winner = eligible.sort((a, b) => rank(b) - rank(a))[0]
  const withhold =
    baseline !== silent && lower(silent, baseline) > 0 && lower(silent, baseline) >= margin
  const choice = winner ?? (withhold ? silent : baseline)
  return {
    action: choice.action,
    reason: winner ? 'switch' : withhold ? 'suppress' : 'retain',
    manualFloor: lower(choice, baseline),
    silentFloor: lower(choice, silent),
    eligible: eligible.length,
    threshold: margin,
    caution: cfg.caution,
  }
}

// Estimate the local sample supply separately from prior strength and from
// formal statistical power. A proxy never switches the experimental endpoint.
export function plan42(
  p: Policy,
  users?: number,
  paidPercent?: number,
  loginPercent?: number,
  borrowed = false,
) {
  const e = p.experiment!,
    o = e.optimization!,
    cap = learningCapacity(p, users, paidPercent, borrowed)
  const cfg = o.intelligence!.program!.autopilot!
  const k = cap.limited ? Math.min(3, p.actions.length) : p.actions.length
  const rate = paidPercent ?? o.ratePercent
  const ratio = ((e.ai / 100) * (o.coveragePercent / 100)) / o.layers
  const scenario = (pct: number) => {
    const probes = (cap.enrolled * ratio * pct) / 100
    const mature = (cap.mature * ratio * pct) / 100
    const expected = (r?: number) => (r == null ? null : (probes * r) / 100)
    return { pct, probes, mature, paid: expected(rate), login: expected(loginPercent) }
  }
  const current = scenario(cap.activePercent)
  const seed = scenario(Math.min(e.coldStart!.explorePercent, o.intelligence!.floorPercent))
  const ceiling = scenario(e.coldStart!.explorePercent)
  const needed = supplyPlan(e, k, { ...o, users: cap.enrolled, ratePercent: rate })?.needed ?? null
  const min =
    needed == null || !ratio ? null : Math.ceil(needed / ((ratio * e.coldStart!.explorePercent) / 100))
  const target = min && Number.isSafeInteger(min) ? min : null
  const advice = !cap.priced
    ? '核实发送和 AI 单价，保留人工路径'
    : !cap.activePercent
      ? '核对先验与保底探测授权'
      : current.probes < 5 * k
        ? '先核验消息回执与点击，暂不接管'
        : current.paid == null || current.paid < 1
          ? '先积累登录反馈，不判定商业增量'
          : !needed || current.mature < needed
            ? '继续分批探索并等待账单成熟'
            : '评估候选，另开冻结确认轮'
  return {
    ...(cfg.journey && { journey: cfg.journey }),
    available: cap.available,
    enrolled: cap.enrolled,
    mature: cap.mature,
    needed,
    target,
    current,
    seed,
    ceiling,
    advice,
    k,
    gap: target == null ? null : Math.max(0, target - cap.enrolled),
    hours: cfg.hours,
    gapHours: cfg.gapHours,
    weeklyMax: cfg.weeklyMax,
  }
}
