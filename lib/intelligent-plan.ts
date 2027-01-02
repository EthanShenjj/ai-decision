import type { Policy } from './domain'
import { supplyPlan } from './exploration'

// A single planning rule for the editor, the locked pilot, and anonymized replay.
// No within-round outcomes may change the probability of joining an experiment.
export function learningCapacity(
  p: Policy,
  users = p.experiment!.optimization!.users,
  ratePercent = p.experiment!.optimization!.ratePercent,
  borrowed = false,
) {
  const e = p.experiment!,
    o = e.optimization!,
    a = o.autonomy!,
    cfg = o.intelligence!
  const refund =
    e.adaptiveLearning!.objective === 'conversion'
      ? 0
      : Math.max(e.confirmation!.refundHours, p.source === 'coffeebar_1772' ? 168 : 0)
  const wait = p.hours + refund
  const available = Math.max(0, Math.min(a.openUsers, Math.floor(a.openCents / a.unitCents)))
  const days = e.confirmation!.dailyUsers
  const traffic = users ?? (days ? Math.floor((days * p.validHours) / 24) : undefined)
  const maxIntake = available * Math.ceil(p.validHours / wait)
  const enrolled = Math.min(traffic ?? Infinity, maxIntake)
  const mature = Math.min(enrolled, available * Math.floor(p.validHours / wait))
  const forecast =
    traffic != null && ratePercent != null
      ? supplyPlan(e, p.actions.length, { ...o, users: enrolled, ratePercent })
      : undefined
  const limited = !forecast || forecast.scarce
  const ceiling = e.coldStart!.explorePercent
  const percent = !limited
    ? ceiling
    : borrowed
      ? Math.min(ceiling, 10)
      : cfg.seedAccepted
        ? Math.min(ceiling, cfg.floorPercent)
        : 0
  const probes = (((((enrolled * e.ai) / 100) * percent) / 100) * o.coveragePercent) / 100 / o.layers
  const events = ratePercent == null ? null : (probes * ratePercent) / 100
  const priced =
    e.adaptiveLearning!.objective === 'conversion' ||
    (e.economics?.aiCostCents != null && e.economics?.sendCostCents != null)
  return {
    traffic,
    ratePercent,
    available,
    wait,
    enrolled,
    mature,
    limited,
    percent,
    probes,
    events,
    needed: forecast?.needed ?? null,
    priced,
    activePercent: priced ? percent : 0,
    reason: !priced
      ? '未确认成本，暂停探测'
      : !limited
        ? '按常规探测上限采样'
        : borrowed
          ? '历史先验辅助'
          : cfg.seedAccepted
            ? '已授权保底探测'
            : '待授权保底探测',
    reservePercent: a.unitCents ? cfg.refundReservePercent : 100,
    // Upper bound, assuming all candidate slots are filled instantly at each release.
    maxIntake,
  }
}
export type Capacity39 = ReturnType<typeof learningCapacity>
