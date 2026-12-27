// V2.5 uses the same eligible, randomized facts as the historical uplift estimator.
// All state is reconstructed from the current manifest. Retracting a reward or
// resetting a canvas therefore retracts its drift evidence and delayed value too.
import { check, day, type Costs, type Policy, type Row, type Score } from './domain'
import { fitIndividual, personalize, type IndividualFit, type Point } from './individual-uplift'
import { costFor, emptyCosts, pricing } from './profit'
import { executionScore, type JointContext } from './joint-context'

const none = 'no_action'
const keys = Object.keys(emptyCosts()) as (keyof Costs)[]
type Fact = Point & {
  at?: number
  serving?: boolean
  donor?: boolean
  paid: number
  costs: Costs
  futureNetCents?: number
  thirtyNetCents?: number
  deductions?: number
}
type Sample = { treated: Fact[]; control: Fact[] }
type Stats = {
  mass: number
  squared: number
  deductions: number
  paid: number
  net: number
  second: number
  costs: Costs
}
type Summary = { treated: Stats; control: Stats }
type Estimate = { deductions?: number; n: number; pay: number; net: number; se2: number; costs: Costs }
type Fit = {
  treated?: Estimate
  control?: Estimate
  donorWeight: number
  priorWeight: number
  terms: IndividualFit
  payment: IndividualFit
  baseline: IndividualFit
}
export type ValueFit = {
  short: Fit
  future?: Fit
  futureControl?: Estimate
  thirty?: Fit
  conserving?: boolean
  focusProbe?: boolean
  state: 'stable' | 'decline' | 'recovered'
  pooledRecovery?: boolean
  localRecovery?: boolean
  probeRebound?: boolean
  sparseRecovery?: { treatedN: number; controlN: number; logEvidence: number }
  sparseReview?: boolean
}

const blank = (): Stats => ({
  mass: 0,
  squared: 0,
  deductions: 0,
  paid: 0,
  net: 0,
  second: 0,
  costs: emptyCosts(),
})
function add(t: Stats, f: Fact) {
  t.deductions += f.mass * (f.deductions ?? 0)
  t.mass += f.mass
  t.squared += f.squaredMass
  t.paid += f.mass * f.paid
  t.net += f.mass * f.net
  t.second += f.mass * f.net ** 2
  for (const k of keys) t.costs[k] += f.mass * f.costs[k]
  return t
}
function combine(a: Stats, b: Stats, sign: number) {
  const out = blank()
  for (const k of ['mass', 'squared', 'paid', 'net', 'second', 'deductions'] as const)
    out[k] = a[k] + sign * b[k]
  for (const k of keys) out.costs[k] = a.costs[k] + sign * b.costs[k]
  return out
}
function summary(pair: Sample): Summary {
  return { treated: pair.treated.reduce(add, blank()), control: pair.control.reduce(add, blank()) }
}
function pool(a: Summary, b: Summary, sign: number): Summary {
  return { treated: combine(a.treated, b.treated, sign), control: combine(a.control, b.control, sign) }
}
const ess = (a: Stats) => (a.squared > 0 && a.mass > 0 ? a.mass ** 2 / a.squared : 0)
const variance = (a: Stats) => Math.max(0, a.second / a.mass - (a.net / a.mass) ** 2)

// A handful of assignments with tiny propensities can make the effective
// size of a busy day very small. For a safety check only, compare factual
// payment rates within the same pre-decision feature cells. Standardize
// the historical rate to today's mix. Never feed these raw counts into
// the causal ranking or use them as evidence of a rebound.
function outageMonitor(rows: Fact[], minimum: number) {
  type Counts = { n: number; paid: number; net: number }
  const byDay = new Map<number, Map<string, Counts>>()
  const history = new Map<string, Counts>()
  const accumulate = (
    bucket: Map<string, Counts>,
    key: string,
    n: number,
    paid: number,
    net: number,
  ) => {
    const c = bucket.get(key) ?? { n: 0, paid: 0, net: 0 }
    c.n += n
    c.paid += paid
    c.net += net
    bucket.set(key, c)
  }
  for (const f of rows) {
    if (f.at == null || !f.squaredMass) continue
    const date = Math.floor((f.at + day / 3) / day)
    const cells = byDay.get(date) ?? new Map<string, Counts>()
    const n = f.mass ** 2 / f.squaredMass
    accumulate(cells, JSON.stringify(f.x), n, n * f.paid, n * f.net)
    byDay.set(date, cells)
  }
  let from = 0,
    through = 0
  return (dates: number[], start: number, end: number) => {
    if (start !== from) {
      history.clear()
      through = from = start
    }
    while (through < end - 1) {
      for (const [key, c] of byDay.get(dates[through++]) ?? [])
        accumulate(history, key, c.n, c.paid, c.net)
    }
    let n = 0,
      total = 0,
      expected = 0,
      actual = 0,
      variance = 0,
      before = 0,
      after = 0
    for (const [key, c] of byDay.get(dates[end - 1]) ?? []) {
      total += c.n
      const h = history.get(key)
      if (!h || h.n < 20) continue
      const rate = (h.paid + 1) / (h.n + 2)
      expected += c.n * rate
      actual += c.paid
      variance += c.n * rate * (1 - rate) * (1 + c.n / h.n)
      before += (c.n * h.net) / h.n
      after += c.net
      n += c.n
    }
    return (
      n >= Math.max(60, minimum, 0.8 * total) &&
      before > 0 &&
      after < before / 2 &&
      actual < expected / 2 &&
      expected - actual > 4.1 * Math.sqrt(Math.max(1, variance))
    )
  }
}

// Replay in time order at geometric horizons. Lock a break when observed:
// later, higher-variance review draws must not make a confirmed outage vanish.
// Replay from the current manifest also handles late corrections and resets.
function currentEpoch(rows: Fact[], minimum: number, control: boolean, adaptive: boolean) {
  const rapid = adaptive && !control ? outageMonitor(rows, minimum) : undefined
  const buckets = new Map<number, Stats>()
  for (const f of rows) {
    if (f.at == null) continue
    const d = Math.floor((f.at + day / 3) / day)
    buckets.set(d, add(buckets.get(d) ?? blank(), f))
  }
  const dates = Array.from(buckets.keys()).sort((a, b) => a - b)
  let start = 0
  let outage: number | undefined
  let state: ValueFit['state'] = 'stable'
  const prefix = [blank()]
  for (const date of dates) prefix.push(combine(prefix.at(-1)!, buckets.get(date)!, 1))
  for (let end = 2; end <= dates.length; end++) {
    const all = combine(prefix[end], prefix[start], -1)
    let split = start
    const reviewing: boolean = state === 'decline'
    let highest = reviewing ? 3.5 : 4.1
    // Check each recent day for a recovery, then widen geometrically.
    for (let span = 1; end - span > start; span = span < 14 ? span + 1 : span * 2) {
      const i = end - span
      const recent = combine(prefix[end], prefix[i], -1)
      const old = combine(all, recent, -1)
      const n = ess(recent),
        m = ess(old)
      if (n + 1e-8 < Math.max(40, minimum) || m + 1e-8 < Math.max(80, minimum)) continue
      const delta = recent.net / recent.mass - old.net / old.mass
      // Successful targeting changes which users get each treatment. A
      // higher factual mean alone must not discard its randomized controls.
      // The control tracks shifts in organic demand in either direction.
      if (!control && !reviewing && delta >= 0) continue
      const noise = Math.sqrt(
        Math.max(1, variance(all), (variance(old) + variance(recent)) / 2) * (1 / n + 1 / m),
      )
      const z = Math.abs(delta) / noise
      if (z > highest) {
        highest = z
        split = i
        state = delta < 0 ? 'decline' : reviewing ? 'recovered' : 'stable'
      }
    }
    if (split === start && !reviewing && rapid?.(dates, start, end)) {
      split = end - 1
      state = 'decline'
    }
    if (split !== start && state === 'decline') outage = dates[split] * day - day / 3
    start = split
  }
  return {
    rows,
    outage,
    cutoff: start ? dates[start] * day - day / 3 : -Infinity,
    state,
  }
}

type Review = Sample & { model: ValueFit; outage: number }

// Give both sides of a contrast the same weight, limited by the weaker
// effective sample size. Summing these cells never mixes an action from
// one stratum with an organic baseline from a different population.
function balanced(s: Stats, n: number) {
  const k = n / s.mass
  const result = {
    mass: n,
    squared: n,
    deductions: s.deductions * k,
    paid: s.paid * k,
    net: s.net * k,
    second: s.second * k,
    costs: emptyCosts(),
  }
  for (const key of keys) result.costs[key] = s.costs[key] * k
  return result
}

// Only run after a confirmed outage. Look for a synchronized rebound in
// the same arm using local (never donor) settled assignments. Recomputing
// from the manifest makes late removals, resets and second outages reversible.
function reviewRecovery(
  group: Review[],
  minimum: number,
  through: number,
  integrated: boolean,
  adaptive: boolean,
  responsive: boolean,
  balancedMode: boolean,
  sparseEvidence: boolean,
) {
  const minLocal = Math.max(12, Math.ceil(minimum / 3))
  const entries = group.map((item) => {
    const days = new Map<number, Summary>()
    const all = blank()
    const controls = blank()
    for (const side of ['treated', 'control'] as const)
      for (const fact of item[side]) {
        if (fact.at == null || fact.at < item.outage) continue
        const date = Math.floor((fact.at + day / 3) / day)
        let pair = days.get(date)
        if (!pair) days.set(date, (pair = { treated: blank(), control: blank() }))
        add(pair[side], fact)
        if (side === 'treated') add(all, fact)
        else if (integrated) add(controls, fact)
      }
    // A single successful local fit right at the threshold can lose support
    // again after the serving probabilities change. Keep the overlap period
    // until the local fit has a margin, without replacing mature objectives.
    const local = item.model.short
    const mature =
      item.model.state === 'recovered' &&
      (item.model.future != null ||
        Math.min(local.treated?.n ?? 0, local.control?.n ?? 0) >= 2 * minimum)
    return {
      item,
      days,
      all,
      controls,
      recent: { treated: blank(), control: blank() },
      daily: blank(),
      mature,
      best: 0,
      local: 0,
    }
  })
  const last = Math.floor((through + day / 3) / day)
  // Simultaneous rebounds can already use the shared test. Moving their
  // control slots to treatment would delay that test for every segment.
  const simultaneous =
    integrated &&
    entries.filter(({ days, controls }) => {
      const latest = days.get(last)?.treated
      return (
        latest &&
        ess(latest) >= 8 &&
        controls.mass > 0 &&
        latest.net / latest.mass > controls.net / controls.mass
      )
    }).length > 1
  for (let span = 1; span <= 14; span++) {
    const date = last - span + 1
    if (date * day - day / 3 <= group[0].outage) break
    const candidates = []
    let total = { treated: blank(), control: blank() }
    let change = 0,
      noise2 = 0
    for (const entry of entries) {
      const next = entry.days.get(date)
      if (next) entry.recent = pool(entry.recent, next, 1)
      if (integrated && next && !entry.mature) {
        const { treated: t, control: c } = next
        // IPW remains within decision day. A full ramp day should contribute
        // more precision than a handful of draws made before the ramp. Require
        // contemporary eligible controls on every contributing day.
        if (ess(t) > 0 && ess(c) > 0) entry.daily = combine(entry.daily, balanced(t, ess(t)), 1)
        if (!simultaneous && span === 1 && entry.item.model.state === 'decline' && ess(t) >= 8) {
          const low = combine(entry.all, t, -1)
          // A one-day signal can only redistribute the existing exploration
          // budget. It never creates a supported local treatment estimate.
          if (
            ess(low) >= minLocal &&
            ess(entry.controls) >= minimum &&
            t.net / t.mass > entry.controls.net / entry.controls.mass &&
            t.net / t.mass - low.net / low.mass >
              2 * Math.sqrt(Math.max(1, variance(entry.all)) * (1 / ess(t) + 1 / ess(low)))
          )
            entry.item.model.probeRebound = true
        }
      }
      if (span < 2 || !next || !entry.days.has(last)) continue
      const { treated: t, control: c } = entry.recent
      const n = Math.min(ess(t), ess(c))
      if (n + 1e-8 < minLocal) continue
      const low = combine(entry.all, t, -1)
      const m = ess(low)
      if (m + 1e-8 < minLocal) continue
      const delta = t.net / t.mass - low.net / low.mass
      const noise =
        Math.max(1, variance(entry.all), (variance(low) + variance(t)) / 2) * (1 / m + 1 / ess(t))
      // A strong peer cannot rescue a locally flat or unprofitable action.
      // Both ends must support the rebound. Without an onset check the
      // large post-ramp volumes can pull outage days into a longer window.
      const latest = entry.days.get(last)!.treated
      const first = next.treated
      const baseline = low.net / low.mass
      if (
        delta <= 2 * Math.sqrt(noise) ||
        t.net / t.mass <= c.net / c.mass ||
        latest.mass <= 0 ||
        latest.net / latest.mass <= baseline ||
        first.mass <= 0 ||
        first.net / first.mass <= baseline + delta / 2
      )
        continue
      const pair = { treated: balanced(t, n), control: balanced(c, n) }
      const signal = delta / Math.sqrt(noise)
      if (integrated && !entry.mature && signal > entry.local && signal > 3.5) {
        const local = localRebound(entry.daily, c, entry.controls, minimum, minLocal)
        if (local) {
          const model = entry.item.model
          model.short = local
          model.state = 'recovered'
          model.localRecovery = true
          delete model.probeRebound
          delete model.pooledRecovery
          delete model.future
          entry.local = signal
        }
      }
      candidates.push({ entry, pair, n, signal })
      total = pool(total, pair, 1)
      change += n * delta
      noise2 += n * n * noise
    }
    if (total.treated.mass + 1e-8 < minimum || change <= 3.5 * Math.sqrt(noise2)) continue
    for (const { entry, pair, n, signal } of candidates) {
      const model = entry.item.model
      // Select the strongest supported break, not a succession of noisy
      // two-day windows. A new confirmed decline starts its own episode.
      if (entry.mature || entry.local || signal <= entry.best) continue
      const peers = pool(total, pair, -1)
      // Leave this cell out of its own prior. Never borrow more than
      // twice the fresh local support, even with many agreeing cohorts.
      const h = Math.max(0, Math.min(2 * n, peers.treated.mass))
      if (n + h + 1e-8 < minimum) continue
      const treated = estimate(pair.treated, blank(), peers.treated, 0, h)!
      const control = estimate(pair.control, blank(), peers.control, 0, h)!
      if (treated.net - control.net <= 1.28 * Math.sqrt(treated.se2 + control.se2)) continue
      model.short = {
        treated,
        control,
        priorWeight: h / (n + h),
        donorWeight: 0,
        terms: [],
        baseline: [],
        payment: [],
      }
      model.state = 'recovered'
      model.pooledRecovery = h > 1e-8
      delete model.probeRebound
      // Until normal support returns the score is for the new window
      // only. Do not carry over stale 90-day labels or individual slopes.
      delete model.future
      entry.best = signal
    }
  }
  if (adaptive) for (const { item, days } of entries) stabilizeRamp(item, days, last, minimum, minLocal)
  if (!responsive) return
  // Collect signals before mutating any fits. Sharing is limited to the
  // same arm, outage and hierarchy. A positive peer changes the evidence
  // threshold only, never the estimated local effect or number of payers.
  const signals = entries.map(({ item, days }) =>
    reviewSparse(item, days, last, minimum, balancedMode, sparseEvidence),
  )
  if (balancedMode) {
    // A first conversion can prioritize fresh randomized probes but cannot
    // authorize serving a peer. Wait for each cell's independent checks.
    const hint = entries.some(({ days }) => [last, last - 1].some((d) => !!days.get(d)?.treated.paid))
    if (hint)
      for (const { item, controls } of entries) {
        if (item.model.sparseReview && ess(controls) >= Math.max(4, minimum / 12)) {
          item.model.focusProbe = true
          delete item.model.conserving
        }
      }
  }
  // A peer with verified serving volume can leave the sparse test before
  // its smaller sibling gets enough draws. Retain only its confirmation,
  // never its observations, provided the last two days still beat control.
  const confirmed =
    sparseEvidence &&
    entries.some(({ item, days }, i) => {
      if (signals[i] || item.model.state !== 'recovered') return false
      const c = item.model.short.control
      return (
        c &&
        [last, last - 1].every((d) => {
          const t = days.get(d)?.treated
          return t && ess(t) >= minimum && t.net / t.mass > c.net
        })
      )
    })
  const corroboration = signals.filter(Boolean).length + Number(confirmed) > 1
  const evidence = signals.reduce((s, r) => s + (r ? Math.min(r.evidence, 6) : 0), confirmed ? 4 : 0)
  for (const signal of signals) {
    // With independent paying dates, accept a corroborated likelihood
    // ratio of 100. A single-day cluster retains the stricter threshold.
    const threshold = signal?.repeated ? Math.log(100) : 6
    if (signal && (signal.independent || (corroboration && (!balancedMode || evidence >= threshold))))
      signal.apply()
  }
}

// When the randomized probes alone would take weeks, test a return to
// the *same segment's* healthy rate against its own confirmed outage.
// Only the statistical test can unlock a bounded, disjoint local prior.
// The local window must independently beat this segment's organic control.
function reviewSparse(
  item: Review,
  days: Map<number, Summary>,
  last: number,
  minimum: number,
  balancedMode: boolean,
  sparseEvidence: boolean,
) {
  const { model, outage } = item
  if (model.future || model.localRecovery || model.pooledRecovery) return
  const first = Math.floor((outage + day / 3) / day)
  const low = days.get(first)?.treated
  if (!low || ess(low) < minimum) return
  const sparse = ess(low) < 8 * minimum
  const thin = sparse && balancedMode
  const sequential = thin && sparseEvidence
  // Do not pay for the maximum review traffic indefinitely. Redistribute
  // within the configured ceiling as soon as a fresh probe converts.
  if (thin && last - first >= 3 && model.state === 'decline') {
    const quiet = [last, last - 1, last - 2].every((d) => !days.get(d)?.treated.paid)
    if (quiet) model.conserving = true
  }
  if (sparse && model.state === 'decline') model.sparseReview = true
  if (last - first < 2 || (!sparse && last - first < 4)) return
  const previous = (facts: Fact[]) => {
    const usable = facts.filter((f) => f.at != null && f.at < outage && f.at >= outage - 180 * day)
    if (!thin) return usable.reduce(add, blank())
    // A single tiny-probability draw should not erase a large randomized
    // historical control. Normalize by daily effective sample size.
    const dates = new Map<number, Stats>()
    for (const f of usable) {
      const d = Math.floor((f.at! + day / 3) / day)
      dates.set(d, add(dates.get(d) ?? blank(), f))
    }
    let total = blank()
    for (const x of dates.values()) if (ess(x) > 0) total = combine(total, balanced(x, ess(x)), 1)
    return total
  }
  const before = previous(item.treated)
  const organic = previous(item.control)
  if (ess(before) < minimum || before.net / before.mass <= 0) return
  const q = ((low.paid / low.mass) * ess(low) + 1) / (ess(low) + 2)
  const p = ((before.paid / before.mass) * ess(before) + 1) / (ess(before) + 2)
  if (p <= 2 * q) return
  let controls = blank()
  for (const [d, pair] of days) {
    const n = ess(pair.control)
    if (d >= last - 13 && n > 0) controls = combine(controls, balanced(pair.control, n), 1)
  }
  const m = ess(controls)
  if (
    m + 1e-8 <
    (sequential
      ? Math.max(2, minimum / 30)
      : thin
        ? Math.max(3, minimum / 20)
        : Math.max(5, minimum / 12))
  )
    return
  let h = 0
  if (ess(organic) >= minimum) {
    const delta = Math.abs(controls.net / controls.mass - organic.net / organic.mass)
    const noise = Math.max(1, variance(controls), variance(organic)) * (1 / m + 1 / ess(organic))
    if (delta <= 2.58 * Math.sqrt(noise))
      h = Math.min(2 * minimum, ess(organic), (sequential ? 29 : thin ? 19 : 11) * m)
  }
  if (m + h + 1e-8 < minimum) return
  const control = estimate(controls, blank(), organic, 0, h)!
  let result:
    { independent: boolean; repeated: boolean; evidence: number; apply: () => void } | undefined
  let recent = blank(),
    best = 0,
    activeDays = 0,
    paidDays = 0
  for (let d = last; d > first && d >= last - 13; d--) {
    const t = days.get(d)?.treated
    if (!t?.mass) {
      if (d === last - 1 && !activeDays) return
      continue
    }
    const size = ess(t)
    // A new failure on real serving traffic vetoes any older positive run.
    if (!activeDays && size >= minimum && t.paid / t.mass < p / 2) return
    recent = combine(recent, balanced(t, size), 1)
    activeDays++
    if (t.paid) paidDays++
    const n = ess(recent)
    if (
      activeDays < 2 ||
      n + 1e-8 <
        (sequential
          ? Math.max(3, minimum / 20)
          : thin
            ? Math.max(4, minimum / 15)
            : Math.max(6, minimum / 10))
    )
      continue
    // One concentrated cluster of payments is only a weak signal, and
    // cannot authorize an independent restart. Keep a preceding zero day
    // in the denominator when it is the only other day with local draws.
    if ((!thin && (paidDays < 2 || !t.paid)) || (thin && !t.paid && activeDays > 2)) continue
    const paid = (n * recent.paid) / recent.mass
    const evidenceAt = (r: number) => paid * Math.log(r / q) + (n - paid) * Math.log((1 - r) / (1 - q))
    const repeated = sequential && paidDays >= 2 && m >= 3
    // Detect a partial return as well as a full return. Fix both
    // alternatives from pre-outage data, never the observed success rate.
    const evidence = repeated ? Math.max(evidenceAt(p), evidenceAt((p + q) / 2)) : evidenceAt(p)
    // Isolated rebounds in low volume need a longer run. Two independent
    // small cells can corroborate each other with a lower local threshold.
    const independent =
      !sparse ||
      (evidence > 5 && paid + 1e-8 >= 5 && paidDays >= 3 && n >= 12) ||
      (sequential && evidence > 6 && paidDays >= 3 && paid + 1e-8 >= 4 && n >= 8 && m >= 4)
    if (paid + 1e-8 < (thin ? 2 : 3) || evidence <= (thin ? 1.25 : sparse ? 3 : 6)) continue
    if (result?.independent && !independent) continue
    if (result?.independent === independent && evidence <= best) continue
    if (
      recent.net / recent.mass <= control.net ||
      recent.paid / recent.mass < (repeated ? (p + q) / 2 : 0.65 * p)
    )
      continue
    const prior = Math.min(ess(before), minimum, (sequential ? 19 : thin ? 14 : 9) * n)
    if (n + prior + 1e-8 < minimum) continue
    const treated = estimate(recent, blank(), before, 0, prior)!
    if (treated.net - control.net <= 1.645 * Math.sqrt(treated.se2 + control.se2)) continue
    best = evidence
    result = {
      independent,
      repeated,
      evidence,
      apply() {
        model.short = {
          treated,
          control,
          priorWeight: Math.max(prior / treated.n, h / control.n),
          donorWeight: 0,
          terms: [],
          payment: [],
          baseline: [],
        }
        model.state = 'recovered'
        model.localRecovery = true
        delete model.conserving
        delete model.focusProbe
        model.sparseRecovery = { treatedN: n, controlN: m, logEvidence: evidence }
        delete model.probeRebound
      },
    }
  }
  return result
}

// After a successful ramp a few pre-ramp exploratory observations can
// dominate pooled IPW forever. Re-estimate from the contiguous, supported
// run of regular traffic. No cached decision or score is carried forward.
function stabilizeRamp(
  item: Review,
  days: Map<number, Summary>,
  last: number,
  minimum: number,
  minLocal: number,
) {
  const { model, outage } = item
  if (model.future || model.short.terms.length || model.short.payment.length) return
  const first = Math.floor((outage + day / 3) / day)
  const serving = new Map<number, Stats>()
  for (const f of item.treated) {
    if (!f.serving || f.at == null || f.at <= outage) continue
    const d = Math.floor((f.at + day / 3) / day)
    if (d > first) serving.set(d, add(serving.get(d) ?? blank(), f))
  }
  let start = last + 1,
    treated = blank()
  for (let d = last; d > first && d > last - 14; d--) {
    const s = serving.get(d),
      pair = days.get(d)
    if (!s || !pair?.control.mass || ess(s) < minimum) break
    // Confirm actual service using the exposure log, then include all
    // randomized draws that day, even users with lower probabilities.
    const n = ess(pair.treated)
    if (n < minimum) break
    treated = combine(treated, balanced(pair.treated, n), 1)
    start = d
  }
  if (start > last || ess(treated) < 2 * minimum) return
  const low = days.get(first)?.treated,
    latest = days.get(last)!.treated
  if (!low || ess(low) < minimum) return
  // One good day without an earlier corroborating probe isn't a rebound.
  const base = low.net / low.mass
  const priorDay = days.get(start - 1)?.treated
  if (start === last && (!priorDay || !priorDay.mass || priorDay.net / priorDay.mass <= base)) return
  const gap = treated.net / treated.mass - base
  const noise = Math.max(1, variance(low), variance(treated)) * (1 / ess(treated) + 1 / ess(low))
  if (gap <= 3.5 * Math.sqrt(noise) || latest.net / latest.mass < base + gap / 2) return

  // The organic series has its own change detector. Shrink noisy post-
  // outage controls toward disjoint, compatible local pre-outage data
  // only while that detector indicates the same organic regime.
  const recent = blank(),
    old = blank()
  for (const f of item.control) {
    if (f.at != null) add(f.at >= outage ? recent : old, f)
  }
  const n = ess(recent),
    m = ess(old)
  if (n < minLocal) return
  let prior = 0
  if (m >= minimum) {
    const difference = Math.abs(recent.net / recent.mass - old.net / old.mass)
    const error = Math.sqrt(Math.max(1, variance(recent), variance(old)) * (1 / n + 1 / m))
    if (difference <= 2.58 * error) prior = Math.min(2 * n, m)
  }
  if (n + prior < minimum) return
  const a = estimate(treated, blank(), blank(), 0, 0)!
  const b = estimate(recent, blank(), old, 0, prior)!
  if (a.net <= b.net + 1.645 * Math.sqrt(a.se2 + b.se2) || latest.net / latest.mass <= b.net) return
  model.short = {
    treated: a,
    control: b,
    priorWeight: prior / (n + prior),
    donorWeight: 0,
    terms: [],
    payment: [],
    baseline: [],
  }
  model.state = 'recovered'
  model.localRecovery = true
  delete model.probeRebound
  delete model.pooledRecovery
}

// A lone recovering segment cannot safely borrow treatment outcomes from a
// still-impaired peer. Allow only earlier, disjoint organic controls from
// the same local outage, and only when they agree with the fresh controls.
// The existing support threshold applies independently to both estimates.
function localRebound(
  daily: Stats,
  recent: Stats,
  controls: Stats,
  minimum: number,
  minLocal: number,
): Fit | undefined {
  const n = ess(recent)
  if (ess(daily) + 1e-8 < minimum || n + 1e-8 < minLocal) return
  const past = combine(controls, recent, -1)
  const m = ess(past)
  let prior = 0
  if (m + 1e-8 >= minLocal) {
    const difference = Math.abs(recent.net / recent.mass - past.net / past.mass)
    const noise = Math.sqrt(Math.max(1, variance(controls)) * (1 / n + 1 / m))
    if (difference <= 1.645 * noise) prior = Math.min(minimum, m, 2 * n)
  }
  if (n + prior + 1e-8 < minimum) return
  const treated = estimate(daily, blank(), blank(), 0, 0)!
  const control = estimate(recent, blank(), past, 0, prior)!
  if (
    treated.net <= recent.net / recent.mass ||
    treated.net - control.net <= 1.645 * Math.sqrt(treated.se2 + control.se2)
  )
    return
  return {
    treated,
    control,
    priorWeight: prior / (n + prior),
    donorWeight: 0,
    terms: [],
    baseline: [],
    payment: [],
  }
}

function estimate(local: Stats, donor: Stats, prior: Stats, d: number, h: number): Estimate | undefined {
  const l = ess(local)
  const n = l + d + h
  if (!n) return
  const result: Estimate = { n, pay: 0, net: 0, se2: 0, costs: emptyCosts() }
  // Beta-binomial posterior mean on effective successes for pay. Net and
  // costs use the same precision weights, keeping accounting additive.
  for (const [s, count] of [
    [local, l],
    [donor, d],
    [prior, h],
  ] as const) {
    if (!count) continue
    const w = count / n / s.mass
    if (s.deductions) result.deductions = (result.deductions ?? 0) + w * s.deductions
    result.pay += w * s.paid
    result.net += w * s.net
    result.se2 += (variance(s) * count) / n ** 2
    for (const k of keys) result.costs[k] += w * s.costs[k]
  }
  result.pay = Math.max(0, Math.min(1, result.pay))
  check(Number.isFinite(result.net + result.se2 + n), 'TRAINING_INVALID')
  return result
}

function fit(
  local: Sample,
  donor: Sample,
  other: Summary,
  numeric: string[],
  minimum: number,
  isControl: boolean,
  hierarchy: boolean,
  future: boolean,
): Fit {
  const source = summary(donor),
    sample = summary(local)
  const size = (s: Summary) => (isControl ? ess(s.control) : Math.min(ess(s.treated), ess(s.control)))
  const n = size(sample)
  // The weaker side limits both priors. Neither the same cell nor a
  // borrowed prior is ever fed back into the parent population.
  const d =
    size(source) + 1e-9 >= minimum
      ? Math.min(2 * minimum, size(source)) * Math.max(0, 1 - n / (4 * minimum))
      : 0
  const h =
    hierarchy && n > 0 && size(other) >= minimum
      ? (Math.min(minimum / 2, size(other) / 10) * minimum) / (minimum + n)
      : 0
  const out: Fit = {
    treated: isControl ? undefined : estimate(sample.treated, source.treated, other.treated, d, h),
    control: estimate(sample.control, source.control, other.control, d, h),
    priorWeight: h / (n + d + h || 1),
    donorWeight: d / (n + d + h || 1),
    terms: [],
    payment: [],
    baseline: [],
  }
  if (!numeric.length) return out
  const complete = (f: Fact) => f.x.length === numeric.length
  // Borrow the source contrast only when the target lacks independent numeric
  // support. Its influence fades out with the same prior as the intercept.
  const transfer = d > 0 && n < Math.max(100, minimum)
  const training = transfer ? donor : local
  const a = training.treated.filter(complete),
    b = training.control.filter(complete)
  if (!isControl) out.terms = fitIndividual(numeric, a, b, minimum)
  if (!future) {
    const paid = (f: Fact) => ({ ...f, net: f.paid })
    const control = b.map(paid)
    // For no_action only the factual control slope is needed.
    const contrast = fitIndividual(
      numeric,
      control,
      isControl ? control : a.map(paid),
      minimum,
      2.58,
      out.baseline,
    )
    out.payment = contrast.map((t) => ({ ...t, slope: -t.slope }))
  }
  if (transfer)
    for (const term of [...out.payment, ...out.baseline, ...out.terms]) {
      term.slope *= out.donorWeight
      term.variance *= out.donorWeight ** 2
    }
  return out
}

export function valueTrainer(p: Policy) {
  const { minSamples: minimum, v250: options } = p.revenue!.uplift!
  const names = options!.individual
    ? p.features.filter((f) => !f.eligibilityOnly && f.type === 'number').map((f) => f.name)
    : []
  const groups = new Map<string, Map<string, Sample>>()
  let through = -Infinity
  function record(group: string, id: string, control: boolean, features: Row, fact: Omit<Fact, 'x'>) {
    check(fact.at == null || Number.isFinite(fact.at), 'TRAINING_INVALID')
    if (!fact.donor && fact.at != null) through = Math.max(through, fact.at)
    check(fact.futureNetCents == null || Number.isSafeInteger(fact.futureNetCents), 'TRAINING_INVALID')
    check(fact.thirtyNetCents == null || Number.isSafeInteger(fact.thirtyNetCents), 'TRAINING_INVALID')
    let cells = groups.get(group)
    if (!cells) groups.set(group, (cells = new Map()))
    let pair = cells.get(id)
    if (!pair) cells.set(id, (pair = { treated: [], control: [] }))
    const x = names.map((name) => features[name])
    pair[control ? 'control' : 'treated'].push({
      ...fact,
      x: x.every((v): v is number => typeof v === 'number') ? x : [],
    })
  }
  function finish(save: (key: string, id: string, fit: ValueFit) => void) {
    const reviews = new Map<string, Review[]>()
    const pooled = new Map<string, Summary>()
    const pending: (() => void)[] = []
    for (const [key, cells] of groups)
      for (const [id, pair] of cells) {
        const local = (facts: Fact[], control: boolean) => {
          const rows = facts.filter((f) => !f.donor)
          return options!.stability
            ? currentEpoch(rows, minimum, control, !!options!.adaptive)
            : { rows, cutoff: -Infinity, outage: undefined, state: 'stable' as const }
        }
        const a = local(pair.treated, false),
          b = local(pair.control, true)
        // An action and its eligible controls must estimate the same epoch.
        // Old controls cannot make a post-break action look profitable.
        const cutoff = Math.max(a.cutoff, b.cutoff)
        const stable = cutoff === -Infinity
        const current = (facts: Fact[]) =>
          stable ? facts : facts.filter((f) => f.at != null && f.at >= cutoff)
        const borrow = (f: Fact) => stable && f.donor && (options!.donorId || options!.intelligent)
        // Decay the fit, never the change detector. Squared weights decay
        // twice as fast, preserving within-cohort effective sample sizes.
        const aged = (facts: Fact[]) =>
          !options!.responsive
            ? facts
            : facts.map((f) => {
                if (f.at == null || f.at >= through) return f
                const k = 2 ** Math.max(-40, (f.at - through) / (90 * day))
                return { ...f, mass: f.mass * k, squaredMass: f.squaredMass * k * k }
              })
        const donor = {
          treated: aged(pair.treated.filter(borrow)),
          control: aged(pair.control.filter(borrow)),
        }
        const samples = { treated: aged(current(a.rows)), control: aged(current(b.rows)) }
        const total = summary(samples)
        pooled.set(id, pool(pooled.get(id) ?? { treated: blank(), control: blank() }, total, 1))
        pending.push(() => {
          const other = pool(pooled.get(id)!, total, -1)
          const short = fit(
            samples,
            donor,
            other,
            names,
            minimum,
            id === none,
            options!.hierarchy && stable,
            false,
          )
          const result: ValueFit = { short, state: a.state }
          if (options!.longTerm && (id !== none || options!.horizonBalance)) {
            const later = (rows: Fact[]) =>
              rows.flatMap((f) => (f.futureNetCents == null ? [] : [{ ...f, net: f.futureNetCents }]))
            const mature = (s: Sample) => ({ treated: later(s.treated), control: later(s.control) })
            const delayed = fit(
              mature(samples),
              mature(donor),
              other,
              names,
              minimum,
              id === none,
              false,
              true,
            )
            if (id === none && (delayed.control?.n ?? 0) + 1e-9 >= minimum)
              result.futureControl = delayed.control
            if (Math.min(delayed.control?.n ?? 0, delayed.treated?.n ?? 0) + 1e-9 >= minimum)
              result.future = delayed
          }
          if (options!.balanced && options!.longTerm) {
            const later = (rows: Fact[]) =>
              rows.flatMap((f) => (f.thirtyNetCents == null ? [] : [{ ...f, net: f.thirtyNetCents }]))
            const mature = (s: Sample) => ({ treated: later(s.treated), control: later(s.control) })
            const data = mature(samples),
              prior = mature(donor)
            if (data.control.length || prior.control.length) {
              const estimate30 = fit(data, prior, other, names, minimum, id === none, false, true)
              if (
                (estimate30.control?.n ?? 0) + 1e-9 >= minimum &&
                (id === none || (estimate30.treated?.n ?? 0) + 1e-9 >= minimum)
              )
                result.thirty = estimate30
            }
          }
          if (options!.fastRecovery && id !== none && a.outage != null && b.cutoff <= a.outage) {
            const episode = JSON.stringify([id, a.outage, options!.hierarchy ? null : key])
            const list = reviews.get(episode) ?? []
            const control = options!.adaptive
              ? b.rows.filter((f) => f.at != null && f.at >= b.cutoff)
              : b.rows
            list.push({ model: result, outage: a.outage, treated: a.rows, control })
            reviews.set(episode, list)
          }
          save(key, id, result)
        })
      }
    for (const build of pending) build()
    for (const group of reviews.values())
      reviewRecovery(
        group,
        minimum,
        through,
        !!options!.integrated,
        !!options!.adaptive,
        !!options!.responsive,
        !!options!.balanced,
        !!options!.sparseEvidence,
      )
  }
  return { record, finish }
}

export function valueScore(
  p: Policy,
  features: Row,
  id: string,
  model?: ValueFit,
  context?: JointContext,
): Score {
  const { capCents, uplift } = p.revenue!
  const base = model?.short
  const isControl = id === none
  const a = isControl ? base?.control : base?.treated,
    b = base?.control
  const treatedN = isControl ? 0 : (a?.n ?? 0),
    controlN = b?.n ?? 0
  const supported = a && b && Math.min(a.n, b.n) + 1e-9 >= uplift!.minSamples
  const predict = (fit: IndividualFit = []) => personalize(fit, features, 0).details
  const short = predict(supported ? base?.terms : [])
  const organic = predict(base?.baseline).adjustmentCents
  const rate = Math.max(0, Math.min(1, (a?.pay ?? 0) + organic + predict(base?.payment).adjustmentCents))
  const controlRate = b && Math.max(0, Math.min(1, b.pay + organic))
  const controlNetCents = b?.pay ? (controlRate! * b.net) / b.pay : (b?.net ?? null)
  const perPayer = a?.pay
    ? {
        couponCents: a.costs.couponCents / a.pay,
        giftCents: a.costs.giftCents / a.pay,
      }
    : undefined
  const costs = costFor(pricing(p, id), 1, rate, perPayer)
  // Both payment and spend are bounded. Reconcile the two heads before
  // comparing arms, including in the loss budget and displayed contrast.
  const common = b ? controlNetCents! - b.net : 0
  const raw = (a?.net ?? 0) + common + short.adjustmentCents + costs.totalCents
  const deduction = a?.deductions ?? 0
  const gross = Math.max(0, Math.min(rate * capCents, raw + deduction)) - deduction
  const effect = isControl ? 0 : supported ? gross - costs.totalCents - controlNetCents! : null
  const later = supported ? model?.future : undefined
  const extra = predict(later?.terms)
  // Shrink uncertain future lift toward zero. No label is never a negative label.
  const delta = later ? later.treated!.net - later.control!.net + extra.adjustmentCents : 0
  const scale =
    later && delta
      ? Math.max(0, 1 - (1.28 * Math.sqrt(later.treated!.se2 + later.control!.se2)) / Math.abs(delta))
      : 0
  const future = later ? delta * scale : null
  const combined = effect == null ? null : effect + (future ?? 0)
  const margin = supported && !isControl && controlRate! >= 0.3 ? 1.645 * Math.sqrt(a.se2 + b.se2) : 0
  const guarded = margin > 0 && (combined ?? 0) <= margin
  const result: Score = {
    id,
    mean: null,
    draw: guarded ? 0 : (combined ?? 0) / capCents,
    uplift: {
      treatedN,
      controlN,
      controlNetCents,
      controlRate,
      effectCents: effect,
      guarded,
      marginCents: margin,
    },
  }
  if (uplift!.v250!.explain) {
    const contributions = new Map<string, number>()
    const clipped = short.adjustmentCents
      ? Math.max(0, Math.min(1, 1 + (gross - raw) / short.adjustmentCents))
      : 1
    for (const c of short.contributions) contributions.set(c.feature, c.cents * clipped)
    for (const c of extra.contributions)
      contributions.set(c.feature, (contributions.get(c.feature) ?? 0) + c.cents * scale)
    result.uplift!.v250 = {
      shortCents: effect,
      futureCents: future,
      combinedCents: combined,
      donorWeight: Math.max(base?.donorWeight ?? 0, later?.donorWeight ?? 0),
      priorWeight: base?.priorWeight ?? 0,
      contributions: Array.from(contributions, ([feature, cents]) => ({ feature, cents })),
    }
  }
  if (!a) return result
  result.netCents = gross - costs.totalCents
  result.mean = result.netCents / capCents
  result.payRate = rate
  if (deduction) result.deductionCents = deduction
  if (uplift!.v250!.balanced) {
    if (later) result.hasFuture = true
    if (uplift!.v250!.horizonBalance) {
      const ninety = isControl ? model?.futureControl : later?.treated
      if (ninety) {
        result.ninetyCents = ninety.net + (isControl ? 0 : extra.adjustmentCents)
        result.ninetySE = Math.sqrt(ninety.se2)
      }
    }
    const mid = model?.thirty
    const extension = isControl ? mid?.control : mid?.treated
    if (extension && (isControl || supported)) result.thirtyCents = extension.net
  }
  result.expectedCents = gross + deduction
  result.expectedCosts = costs
  result.payerCents = rate ? result.expectedCents / rate : 0
  return context && uplift!.v250!.integrated ? executionScore(p, result, context, future ?? 0) : result
}

// Freeze the full probability vector before the draw. Neither the pay floor
// nor a low-value action may eliminate the randomized comparison.
export function valueExploration(
  p: Policy,
  scores: Score[],
  state: (id: string) => ValueFit | undefined,
) {
  const { minSamples, exploreBps, v250 } = p.revenue!.uplift!
  const max = exploreBps / 10000
  const active = scores.filter((s) => s.id !== none)
  const drift = active.filter((s) => state(s.id)?.state === 'decline').map((s) => s.id)
  const recovered = active.filter((s) => state(s.id)?.state === 'recovered').map((s) => s.id)
  const head = Math.max(0, ...scores.map((s) => s.draw)) * p.revenue!.capCents
  const leader = scores[0].draw > 1e-12 ? scores[0] : scores.find((s) => s.id === none)!
  const gaps = scores.map((s) => Math.max(0, head - s.draw * p.revenue!.capCents))
  const support = Math.min(...active.map((s) => Math.min(s.uplift!.controlN, s.uplift!.treatedN)))
  const adapt = v250!.exploration && max < 1 && support >= minSamples
  const reviewing = active.filter(
    (s) =>
      drift.includes(s.id) ||
      (recovered.includes(s.id) && s.uplift!.effectCents == null) ||
      state(s.id)?.pooledRecovery ||
      state(s.id)?.localRecovery,
  )
  const review = reviewing.length > 0
  const probing = reviewing.filter((s) => state(s.id)?.probeRebound)
  const sparse = active.filter((s) => state(s.id)?.sparseRecovery).map((s) => s.id)
  const thin = reviewing.filter((s) => state(s.id)?.sparseReview)
  const focus = thin.filter((s) => state(s.id)?.focusProbe)
  const weights = scores.map((s, i) => {
    if (v250!.exploration && max < 1 && review) {
      if (v250!.balanced && state(s.id)?.sparseRecovery && s.id === leader.id) return 1
      if (focus.length) {
        if (s.id === none) return 1.25
        if (focus.includes(s)) return v250!.sparseEvidence ? 6 + 10 / focus.length : 5 + 4 / focus.length
      }
      if (thin.length) {
        if (s.id === none) return 3
        if (thin.includes(s)) return 5 + 2 / thin.length
      }
      if (s.id === none) return probing.length ? 3 : 5
      if (probing.includes(s)) return 5 + 2 / probing.length
      return reviewing.includes(s) ? 5 : 1
    }
    if (!adapt) return 1
    const loss = gaps[i] / Math.max(1, Math.abs(leader.netCents ?? head))
    const priority = s.id === none || drift.includes(s.id) ? 2 : 1
    return 0.35 + priority / (1 + 6 * loss)
  })
  const sum = weights.reduce((a, b) => a + b, 0)
  const shares = Object.fromEntries(scores.map((s, i) => [s.id, weights[i] / sum]))
  const expense = scores.reduce((v, s, i) => v + gaps[i] * shares[s.id], 0)
  const ceiling = 0.005 * Math.max(0, leader.netCents ?? 0)
  const conserve =
    v250!.balanced &&
    v250!.exploration &&
    max < 1 &&
    reviewing.length > 0 &&
    reviewing.every((s) => state(s.id)?.conserving)
  const ramped =
    v250!.balanced && v250!.exploration && max < 1 && sparse.includes(leader.id) && !drift.length
  const rate = ramped
    ? max * (v250!.sparseEvidence ? 0.35 : 0.55)
    : conserve
      ? 0.82 * max
      : adapt
        ? Math.max(
            max * (review ? 1 : 0.1),
            Math.min(
              max,
              max * Math.sqrt((2 * minSamples) / support),
              expense ? ceiling / expense : max,
            ),
          )
        : max
  return {
    rate,
    shares,
    sparse,
    drift,
    recovered,
    ...(v250!.fastRecovery && {
      fastRecovery: {
        reviewing: reviewing.map((s) => s.id),
        pooled: active.filter((s) => state(s.id)?.pooledRecovery).map((s) => s.id),
      },
    }),
    exploreLossCents: rate * expense,
    transferred: scores.some((s) => (s.uplift?.v250?.donorWeight ?? 0) > 0),
    longTerm: active.some((s) => !!state(s.id)?.future && s.uplift?.effectCents != null),
  }
}
