// Standalone offline summary. Import the attribution contract as a type only:
// rebuilding the report must never run a new experiment or open a workspace.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { pairedDifferences } from '../lib/evaluation-stats'
import type { runAttribution } from './attribution-v265'

const path = 'docs/learning-v265'
const names = { v262: 'V2.6.2', v265: 'V2.6.5' } as const
const versions = Object.keys(names) as (keyof typeof names)[]
const channels = { sms: '短信', email: '邮件', push: 'Push', all: '全部渠道' }
type Version = keyof typeof names
type Channel = keyof typeof channels
type Scene = 'restore' | 'validation' | 'stable' | 'sustained' | 'partial' | 'local' | 'slow'
type Day = Record<
  | 'sms'
  | 'members'
  | 'memberSms'
  | 'paid'
  | 'net'
  | 'probes'
  | 'loss'
  | 'spend'
  | 'drift'
  | 'recovered'
  | 'bad'
  | 'impaired'
  | 'triggered',
  number
>
type Trial = { seed: number } & Record<Version, { days: Day[] }>
type Sample = { daily: number; trials: Trial[] }
type Experiment = {
  days: number
  drop: number
  restore: number
  floor: number
  hash: string
  usage: { cpuCores: number; elapsedMs: number }
  results: Record<Scene, Sample>
  attribution: ReturnType<typeof runAttribution>[]
  overlap: ReturnType<typeof runAttribution>[]
}
const data: Experiment = JSON.parse(readFileSync(path + '.json', 'utf8'))
const { days, drop, restore, floor, usage, results, attribution, overlap } = data
assert.ok(drop > 0 && restore >= drop + 2 && days >= restore + 2 && floor > 0 && floor <= 1)
assert.match(data.hash, /^[a-f0-9]+$/i)
assert.ok(usage.cpuCores >= 0 && usage.elapsedMs > 0)
const counts = (values: number[], max: number) => {
  for (const x of values) assert.ok(Number.isSafeInteger(x) && x >= 0 && x <= max)
}
const seeds = new Set<number>()
for (const { daily, trials } of Object.values(results)) {
  assert.ok(Number.isSafeInteger(daily) && daily > 0 && trials.length)
  for (const t of trials) {
    assert.ok(Number.isSafeInteger(t.seed) && !seeds.has(t.seed))
    seeds.add(t.seed)
    for (const v of versions) {
      assert.equal(t[v].days.length, days)
      for (const [i, d] of t[v].days.entries()) {
        counts(
          [
            d.sms,
            d.paid,
            d.members,
            d.memberSms,
            d.probes,
            d.drift,
            d.recovered,
            d.triggered,
            d.bad,
            d.impaired,
          ],
          daily,
        )
        assert.equal(d.members, t.v262.days[i].members)
        assert.equal(d.impaired, t.v262.days[i].impaired)
        assert.ok(d.memberSms <= Math.min(d.members, d.sms) && d.sms - d.memberSms <= daily - d.members)
        assert.ok(
          d.bad <= Math.min(d.impaired, d.sms) &&
            d.triggered >= Math.max(d.drift, d.recovered) &&
            d.triggered <= d.drift + d.recovered,
        )
        assert.ok(d.spend >= 0 && d.loss >= 0 && Number.isFinite(d.net + d.spend + d.loss))
      }
    }
  }
}
for (const group of [attribution, overlap])
  assert.ok(group.length && new Set(group.map((t) => t.seed)).size === group.length)
for (const a of [...attribution, ...overlap]) {
  assert.ok(a.size > 0 && a.testSize > 0 && a.calibrationSize > 0)
  assert.deepEqual(a.v262.evidence, a.v265.evidence)
  for (const v of versions) {
    counts([a[v].paid], a.testSize)
    assert.ok(Number.isFinite(a[v].net))
    const selected = Object.values(a[v].selected)
    counts(selected, a.testSize)
    assert.equal(
      selected.reduce((n, x) => n + x, 0),
      a.testSize,
    )
    const cells = a[v].byChannel
    for (const key of ['n', 'actual', 'predicted', 'tp'] as const)
      assert.equal(cells.sms[key] + cells.email[key] + cells.push[key], cells.all[key])
    for (const ch of Object.keys(channels) as Channel[]) {
      const c = a[v].byChannel[ch]
      counts([c.n, c.actual, c.predicted, c.tp], 2 * a.size)
      assert.ok(c.tp <= Math.min(c.actual, c.predicted) && c.actual + c.predicted - c.tp <= c.n)
      assert.equal(c.n, a.v262.byChannel[ch].n)
      assert.equal(c.actual, a.v262.byChannel[ch].actual)
    }
  }
}
function combine(a: Sample, b: Sample) {
  assert.equal(a.daily, b.daily)
  const trials = [...a.trials, ...b.trials]
  assert.equal(new Set(trials.map((t) => t.seed)).size, trials.length)
  return { daily: a.daily, trials }
}
const full = combine(results.restore, results.validation)
const local = combine(results.partial, results.local)
const periods = [
  ['全体恢复 · 合并', full, false],
  ['全体恢复 · 原批次', results.restore, false],
  ['全体恢复 · 追加批次', results.validation, false],
  ['仅会员恢复 · 合并', local, true],
  ['仅会员恢复 · 原批次', results.partial, true],
  ['仅会员恢复 · 追加批次', results.local, true],
] as const
const scenarios = [full, local, results.stable, results.sustained]
const failuresOnly = combine(combine(full, local), results.sustained)
const slow = results.slow

const num = (x: number, digits = 0) =>
  x.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
const pct = (x: number) => num(100 * x, 2) + '%'
const amount = (cents: number) => '¥' + num(cents / 100, 2)
const signed = (x: number, unit: string) => (x > 0 ? '+' : '') + num(x, 2) + unit
const ratio = (n: number, total: number) =>
  total ? pct(n / total) + '<small>' + num(n) + ' / ' + num(total) + '</small>' : '—'
const sum = (rows: Day[], k: keyof Day) => rows.reduce((a, d) => a + d[k], 0)
const mean = (values: number[]) => values.reduce((s, v) => s + v, 0) / values.length
const time = (values: number[]) => (values.length ? num(mean(values), 2) + ' 天' : '—')
const row = (v: Version, cells: string[]) =>
  `<tr class="${v}"><th scope="row">${names[v]}</th>${cells.map((c) => '<td>' + c + '</td>').join('')}</tr>`
const table = (label: string, headings: string[], rows: string[]) =>
  `<div class="scroll" role="region" tabindex="0" aria-label="${label}"><table><thead><tr>${headings.map((h) => '<th scope="col">' + h + '</th>').join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`

const change = (next: number, before: number) =>
  before > 0 ? signed(100 * (next / before - 1), '%') : '—'
function share(d: Day, n: number, member: boolean) {
  if (!member) return d.sms / n
  assert.ok(d.members > 0)
  return d.memberSms / d.members
}

function timing(rows: Day[], n: number, member: boolean) {
  const rates = rows.map((d) => share(d, n, member))
  const hit = (start: number, end: number, match: (p: number) => boolean) => {
    for (let i = start; i + 1 < end; i++) if (match(rates[i]) && match(rates[i + 1])) return i - start
    return null
  }
  // The speed metric includes every outage. Keep the original pre-outage
  // share gate for the stricter V2.6.2 recovery metric.
  const firstLow = hit(drop, restore, (p) => p <= 0.2)
  const highBefore = mean(rates.slice(0, drop)) >= 0.8
  const cut = highBefore ? firstLow : null
  const resume = cut == null ? null : hit(restore, days, (p) => p >= 0.8)
  const retained = resume != null && rates.slice(-2).every((p) => p >= 0.8)
  const uninterrupted = resume != null && rates.slice(restore + resume).every((p) => p >= 0.8)
  return { firstLow, highBefore, cut, resume, retained, uninterrupted }
}
function recovery(s: Sample, member: boolean) {
  const pairs = s.trials.map((t) => ({
    v262: timing(t.v262.days, s.daily, member),
    v265: timing(t.v265.days, s.daily, member),
  }))
  const common = pairs.filter((t) => t.v262.resume != null && t.v265.resume != null)
  const stats = (v: Version) => ({
    cut: pairs.filter((t) => t[v].cut != null).length,
    success: pairs.flatMap((t) => t[v].resume ?? []),
    matched: common.map((t) => t[v].resume!),
    retained: pairs.filter((t) => t[v].retained).length,
    uninterrupted: pairs.filter((t) => t[v].uninterrupted).length,
    fell: pairs.filter((t) => t[v].resume != null && !t[v].uninterrupted).length,
    held: common.filter((t) => t[v].uninterrupted).length,
  })
  return { v262: stats('v262'), v265: stats('v265') }
}
function outcomes(s: Sample, v: Version, start = 0) {
  const rows = s.trials.flatMap((t) => t[v].days.slice(start))
  const n = rows.length * s.daily
  const net = sum(rows, 'net')
  const pass = rows.filter((d) => d.paid / s.daily >= floor).length
  const runs = s.trials.filter(
    (t) => sum(t[v].days.slice(start), 'paid') / ((days - start) * s.daily) >= floor,
  ).length
  return {
    n,
    net,
    per10k: (net * 10000) / n,
    pass,
    periods: rows.length,
    runs,
    pay: sum(rows, 'paid') / n,
  }
}
function finance(s: Sample, start = 0) {
  return table(
    '付费和净收益',
    ['版本', '实际付费率', '逐日达标率', '整段达标率', '累计净收益', '每万人净收益'],
    versions.map((v) => {
      const t = outcomes(s, v, start)
      return row(v, [
        pct(t.pay),
        ratio(t.pass, t.periods),
        ratio(t.runs, s.trials.length),
        amount(t.net),
        amount(t.per10k),
      ])
    }),
  )
}
function timings(s: Sample, member: boolean) {
  const r = recovery(s, member)
  const n = s.trials.length
  return table(
    '减发与放量',
    [
      '版本',
      '满足减发条件',
      '恢复成功率',
      '成功轮次耗时',
      '共同成功耗时',
      '末两日均达标',
      '恢复后从未跌破',
      '共同成功且未回落',
      '成功后回落率',
    ],
    versions.map((v) => {
      const t = r[v]
      return row(v, [
        t.cut + ' / ' + n,
        ratio(t.success.length, n),
        time(t.success),
        time(t.matched) + '<small>共同成功 ' + t.matched.length + ' 轮</small>',
        ratio(t.retained, n),
        ratio(t.uninterrupted, n),
        ratio(t.held, t.matched.length),
        ratio(t.fell, t.success.length),
      ])
    }),
  )
}

function cutSpeed(s: Sample) {
  const pairs = s.trials.map((t) => ({
    seed: t.seed,
    v262: timing(t.v262.days, s.daily, false),
    v265: timing(t.v265.days, s.daily, false),
  }))
  const common = pairs.filter((x) => x.v262.firstLow != null && x.v265.firstLow != null)
  const delayed = pairs.filter((x) => versions.some((v) => (x[v].firstLow ?? Infinity) > 1))
  const stats = (v: Version) => {
    const latencies = pairs.flatMap((x) => x[v].firstLow ?? [])
    const matched = common.map((x) => x[v].firstLow!)
    const nextDay = latencies.filter((days) => days <= 1).length
    const highBefore = pairs.filter((x) => x[v].highBefore).length
    return { latencies, matched, nextDay, highBefore }
  }
  return { v262: stats('v262'), v265: stats('v265'), delayed }
}
function cutReport(s: Sample) {
  const stats = cutSpeed(s)
  const n = s.trials.length
  const rows = (v: Version, start: number, end: number) =>
    s.trials.flatMap((t) => t[v].days.slice(start, end))
  const metrics = table(
    '各版本减发速度',
    [
      '版本',
      '失效前日均 ≥ 80%',
      '次日内完成',
      '失效期内完成',
      '完成轮次耗时',
      '共同完成耗时',
      '最慢完成耗时',
    ],
    versions.map((v) => {
      const t = stats[v]
      return row(v, [
        ratio(t.highBefore, n),
        ratio(t.nextDay, n),
        ratio(t.latencies.length, n),
        time(t.latencies),
        time(t.matched) + '<small>共 ' + t.matched.length + ' 轮</small>',
        t.latencies.length ? Math.max(...t.latencies) + ' 天' : '—',
      ])
    }),
  )
  const outcomes = table(
    '失效期付费与收益',
    [
      '版本',
      '短信占比',
      '次日起短信占比',
      '实际付费率',
      '逐日达标率',
      '次日起逐日达标率',
      '净收益',
      '净收益 / 万人',
    ],
    versions.map((v) => {
      const outage = rows(v, drop, restore)
      const after = rows(v, drop + 1, restore)
      const decisions = outage.length * s.daily
      const pass = (xs: Day[]) => ratio(xs.filter((d) => d.paid / s.daily >= floor).length, xs.length)
      return row(v, [
        ratio(sum(outage, 'sms'), decisions),
        ratio(sum(after, 'sms'), after.length * s.daily),
        pct(sum(outage, 'paid') / decisions),
        pass(outage),
        pass(after),
        amount(sum(outage, 'net')),
        amount((sum(outage, 'net') * 10000) / decisions),
      ])
    }),
  )
  const daily = table(
    '逐日减发情况',
    ['日期', '版本', '短信占比', '付费率', '未达标轮次', '净收益'],
    Array.from({ length: restore - drop }, (_, k) => {
      const i = drop + k
      return versions.map((v) => {
        const d = rows(v, i, i + 1)
        const sms = pct(sum(d, 'sms') / (n * s.daily))
        const pay = pct(sum(d, 'paid') / (n * s.daily))
        const misses = d.filter((x) => x.paid / s.daily < floor).length
        return `<tr class="${v}"><th scope="row">第 ${i + 1} 天</th><td>${names[v]}</td><td>${sms}</td><td>${pay}</td><td>${misses} / ${n}</td><td>${amount(sum(d, 'net'))}</td></tr>`
      })
    }).flat(),
  )
  const late = stats.delayed.length
    ? table(
        '减发延迟轮次',
        ['随机种子', 'V2.6.2 减发耗时', 'V2.6.5 减发耗时'],
        stats.delayed.map((x) => {
          const values = versions.map((v) => (x[v].firstLow == null ? '未完成' : x[v].firstLow + ' 天'))
          return `<tr><th scope="row">${x.seed}</th><td>${values.join('</td><td>')}</td></tr>`
        }),
      )
    : '<p>所有轮次两版均在次日内完成减发。</p>'
  return `${metrics}${outcomes}<details><summary>逐日查看短信、付费与收益，核对 ${stats.delayed.length} 轮延迟或未完成的实验</summary>${daily}${late}</details>`
}

function trend(s: Sample, member: boolean) {
  const x = (day: number) => 54 + ((day + 0.5) * 900) / days,
    y = (p: number) => 214 - 184 * p
  const points = versions.map((v) =>
    Array.from({ length: days }, (_, i) =>
      mean(s.trials.map((t) => share(t[v].days[i], s.daily, member))),
    ),
  )
  const graph = points
    .map((series, j) => {
      const color = j ? '#007768' : '#7b58a3'
      const xy = series.map((p, i) => x(i) + ',' + y(p)).join(' ')
      return (
        `<polyline points="${xy}" fill="none" stroke="${color}" stroke-width="3" ${!j ? 'stroke-dasharray="7 5"' : ''}/>` +
        series
          .map(
            (p, i) =>
              `<circle cx="${x(i)}" cy="${y(p)}" r="${j ? 3.4 : 5}" stroke="${color}" stroke-width="1.7" fill="${j ? color : 'white'}"><title>${names[versions[j]]} · 第 ${i + 1} 天 · ${pct(p)}</title></circle>`,
          )
          .join('')
      )
    })
    .join('')
  return `<div class="scroll graph" tabindex="0" role="region" aria-label="各日短信占比">
  <svg viewBox="0 0 970 250" role="img" aria-label="各日短信分配比例，虚线为 V2.6.2，实线为 V2.6.5">
    <rect x="${x(drop - 0.5)}" y="26" width="${x(restore) - x(drop)}" height="188" fill="#fff1da"/>
    ${[0, 0.2, 0.5, 0.8, 1].map((p) => `<text x="44" y="${y(p) + 4}" text-anchor="end">${100 * p}%</text><path d="M54 ${y(p)}h900" stroke="#cad9de" stroke-dasharray="${p === 0.2 || p === 0.8 ? '5 3' : '0'}"/>`).join('')}
    ${points[0].map((_, i) => `<text x="${x(i)}" y="238" text-anchor="middle">${i + 1}</text>`).join('')}
    <text x="${x(drop)}" y="16">短信失效</text><text x="${x(restore)}" y="16">渠道恢复</text>
    ${graph}
  </svg></div>`
}
function period(label: string, s: Sample, member: boolean) {
  const delta = s.trials.map(
    (t) => ((sum(t.v265.days, 'net') - sum(t.v262.days, 'net')) * 10000) / (days * s.daily),
  )
  const interval = pairedDifferences(delta, 0.95, 1)
  const risk = member ? failures(s) : ''
  return `<section data-period="${label}"><h3>${label} · ${s.trials.length} 轮</h3>
    ${timings(s, member)}
    <div class="heading"><h3>${member ? '会员' : '全体用户'}每日短信占比</h3><p><b class="old">┄ V2.6.2</b>　<b class="new">━ V2.6.5</b></p></div>
    ${trend(s, member)}
    <p>曲线为各轮占比的逐日均值。上表先在每轮内判断是否达到连续两天的标准，再统计成功率。</p>
    ${member ? '<h3>未恢复的非会员是否被误触达</h3>' + risk : ''}
    <h3>全体用户 · 第 1 至 ${days} 天</h3>${finance(s)}
    <p>新版净收益更高的轮次为 ${delta.filter((x) => x > 0).length} / ${s.trials.length}。每万人净收益差 ${signed(mean(delta) / 100, ' 元')}。${interval ? '按轮次配对的 95% t 区间为 ' + signed(interval.low / 100, ' 元') + ' 至 ' + signed(interval.high / 100, ' 元') + '。区间仅反映本批模拟的随机波动，未做多重比较校正。' : ''}</p>
    <h3>全体用户 · 第 ${restore + 1} 至 ${days} 天</h3>${finance(s, restore)}
    <details><summary>逐轮核对恢复耗时、末两日达标和净收益差</summary>
    ${table(
      '逐轮明细',
      ['随机种子', 'V2.6.2 恢复', 'V2.6.5 恢复', '净收益差（元）'],
      s.trials.map((t) => {
        const cells = versions.map((v) => {
          const r = timing(t[v].days, s.daily, member)
          return !r.highBefore
            ? '未满足失效前占比'
            : r.cut == null
              ? '未完成减发'
              : r.resume == null
                ? '未恢复'
                : r.resume +
                  ' 天 · ' +
                  (r.uninterrupted ? '持续达标' : r.retained ? '回落后再达标' : '末两日未达标')
        })
        return `<tr><th scope="row">${t.seed}</th><td>${cells[0]}</td><td>${cells[1]}</td><td>${signed((sum(t.v265.days, 'net') - sum(t.v262.days, 'net')) / 100, '')}</td></tr>`
      }),
    )}</details>
  </section>`
}

function stable(s: Sample) {
  const alarms = table(
    '稳定期误报',
    ['版本', '误触发类型', '涉及轮次', '涉及天数', '涉及决策'],
    versions.flatMap((v) =>
      (['triggered', 'drift', 'recovered'] as const).map((k) => {
        const rows = s.trials.flatMap((t) => t[v].days)
        const n = s.trials.filter((t) => t[v].days.some((d) => d[k] > 0)).length
        return row(v, [
          k === 'triggered' ? '任一误判' : k === 'drift' ? '误判失效' : '误判恢复',
          ratio(n, s.trials.length),
          ratio(rows.filter((d) => d[k] > 0).length, rows.length),
          ratio(sum(rows, k), rows.length * s.daily),
        ])
      }),
    ),
  )
  const cost = table(
    '稳定期探索成本',
    ['版本', '探索占比', '探索触达费用', '费用 / 万人', '探索机会损失', '损失 / 万人', '损失率'],
    versions.map((v) => {
      const rows = s.trials.flatMap((t) => t[v].days)
      const { n, net } = outcomes(s, v)
      const spend = sum(rows, 'spend'),
        loss = sum(rows, 'loss')
      return row(v, [
        ratio(sum(rows, 'probes'), n),
        amount(spend),
        amount((spend * 10000) / n),
        amount(loss),
        amount((loss * 10000) / n),
        net > 0 ? pct(loss / net) : '—',
      ])
    }),
  )
  return `${alarms}<p>按出现过误判的轮次、轮次日和处于该状态的决策分别统计。相同状态可能持续多日，两类误判不相加。</p>
    ${cost}<p>费用为探索实际发生的渠道和补贴成本，已包含在净收益中。机会损失只累计模拟中探索相对常规分配少赚的部分，以同期净收益为分母。两项不能重复扣除。</p>
    <details><summary>查看稳定期付费与收益</summary>${finance(s)}</details>`
}

function failures(s: Sample) {
  return table(
    '失效保护',
    ['版本', '后段短信占比', '失效人群短信率', '减发后全量反弹', '全期逐日达标', '全期净收益 / 万人'],
    versions.map((v) => {
      const rows = s.trials.flatMap((t) => t[v].days.slice(restore))
      const n = rows.length * s.daily
      const t = outcomes(s, v)
      const surged = s.trials.filter((t) => {
        const r = timing(t[v].days, s.daily, false)
        return r.resume != null
      }).length
      const impaired = sum(rows, 'impaired')
      return row(v, [
        pct(sum(rows, 'sms') / n),
        impaired ? ratio(sum(rows, 'bad'), impaired) : '—',
        ratio(surged, s.trials.length),
        pct(t.pass / t.periods),
        amount(t.per10k),
      ])
    }),
  )
}

function audit(v: Version, ch: Channel, group = attribution) {
  const total = (field: 'n' | 'actual' | 'predicted' | 'tp') =>
    group.reduce((n, t) => n + t[v].byChannel[ch][field], 0)
  const n = total('n'),
    tp = total('tp'),
    actual = total('actual'),
    predicted = total('predicted')
  return {
    n,
    actual,
    predicted,
    tp,
    accuracy: n ? (n - actual - predicted + 2 * tp) / n : null,
    precision: predicted ? tp / predicted : null,
    recall: actual ? tp / actual : null,
    f1: actual + predicted ? (2 * tp) / (actual + predicted) : null,
  }
}
const maybePct = (p: number | null) => (p == null ? '—' : pct(p))
function channelsTable(group = attribution) {
  return table(
    '按渠道核对真实归属',
    [
      '渠道',
      '版本',
      '精确率',
      '召回率',
      'F1',
      '准确率',
      '分配数',
      '实际响应',
      '获归因',
      '正确归因',
      '误归因',
      '漏归因',
    ],
    (Object.keys(channels) as Channel[]).flatMap((ch) =>
      versions.map((v) => {
        const x = audit(v, ch, group)
        return `<tr class="${v}"><th scope="row">${channels[ch]}</th><td>${names[v]}</td><td><b>${maybePct(x.precision)}</b></td><td>${maybePct(x.recall)}</td><td>${maybePct(x.f1)}</td><td>${maybePct(x.accuracy)}</td><td>${num(x.n)}</td><td>${num(x.actual)}</td><td>${num(x.predicted)}</td><td>${num(x.tp)}</td><td>${num(x.predicted - x.tp)}</td><td>${num(x.actual - x.tp)}</td></tr>`
      }),
    ),
  )
}
const testCount = (group: typeof attribution) => group.reduce((n, t) => n + t.testSize, 0)
const historySize = attribution.reduce((n, t) => n + t.size, 0)
const calibrationSize = attribution.reduce((n, t) => n + t.calibrationSize, 0)
const evidence = (k: keyof (typeof attribution)[number]['v262']['evidence']) =>
  attribution.reduce((n, t) => n + t.v262.evidence[k], 0)
const sumTest = (v: Version, k: 'paid' | 'net', group = attribution) =>
  group.reduce((n, t) => n + t[v][k], 0)
function testFinance(group = attribution) {
  const testSize = testCount(group)
  return table(
    '独立测试用户的十天实际付费与净收益',
    ['版本', '短信', '邮件', 'Push', '不触达', '实际付费率', '达标批次', '累计净收益', '每万人净收益'],
    versions.map((v) => {
      const net = sumTest(v, 'net', group)
      const share = (id: keyof (typeof attribution)[number]['v262']['selected']) =>
        pct(group.reduce((n, t) => n + t[v].selected[id], 0) / testSize)
      return row(v, [
        share('sms'),
        share('email'),
        share('push'),
        share('no_action'),
        ratio(sumTest(v, 'paid', group), testSize),
        ratio(group.filter((t) => t[v].paid / t.testSize >= floor).length, group.length),
        amount(net),
        amount((net * 10000) / testSize),
      ])
    }),
  )
}
function batchFinance(group = attribution) {
  return table(
    '独立用户各批次表现',
    ['随机种子', '版本', '测试人数', '实际付费率', '累计净收益', '净收益变化'],
    group.flatMap((t) =>
      versions.map((v) => {
        const x = t[v]
        const delta = v === 'v262' ? '基线' : change(x.net, t.v262.net)
        return `<tr class="${v}"><th scope="row">${t.seed}</th><td>${names[v]}</td><td>${num(t.testSize)}</td><td>${pct(x.paid / t.testSize)}</td><td>${amount(x.net)}</td><td>${delta}</td></tr>`
      }),
    ),
  )
}
function total(batch: Sample[], v: Version) {
  const results = batch.map((s) => outcomes(s, v))
  const n = results.reduce((a, b) => a + b.n, 0)
  const net = results.reduce((a, b) => a + b.net, 0)
  const pass = results.reduce((a, b) => a + b.pass, 0)
  const periods = results.reduce((a, b) => a + b.periods, 0)
  const runs = results.reduce((a, b) => a + b.runs, 0)
  const trials = batch.reduce((a, b) => a + b.trials.length, 0)
  const paid = batch.reduce(
    (a, s) =>
      a +
      sum(
        s.trials.flatMap((t) => t[v].days),
        'paid',
      ),
    0,
  )
  return { n, net, pass, periods, runs, trials, paid }
}
function totals() {
  const labels = ['全体恢复', '仅会员恢复', '稳定投放', '持续失效', '全部场景']
  return table(
    '场景汇总',
    ['场景', '版本', '每版决策量', '实际付费率', '逐日达标率', '整轮达标率', '净收益', '变化率'],
    [...scenarios.map((s) => [s]), scenarios].flatMap((batch, i) => {
      const before = total(batch, 'v262').net
      return versions.map((v) => {
        const t = total(batch, v)
        return `<tr class="${v}"><th scope="row">${labels[i]}</th><td>${names[v]}</td><td>${num(t.n)}</td><td>${pct(t.paid / t.n)}</td><td>${ratio(t.pass, t.periods)}</td><td>${ratio(t.runs, t.trials)}</td><td>${amount(t.net)}</td><td>${v === 'v262' ? '基线' : change(t.net, before)}</td></tr>`
      })
    }),
  )
}
const card = (name: string, value: string, detail: string) =>
  `<article><h3>${name}</h3><strong>${value}</strong><p>${detail}</p></article>`
const base = total(scenarios, 'v262'),
  latest = total(scenarios, 'v265')
const allUsers = recovery(full, false)
const cuts = cutSpeed(failuresOnly)
const original = audit('v262', 'all'),
  candidate = audit('v265', 'all')
const falsePositives = (x: ReturnType<typeof audit>) => num(x.predicted - x.tp)
const misses = (x: ReturnType<typeof audit>) => num(x.actual - x.tp)
const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>V2.6.5 · 恢复放量、失效减发与渠道归因</title>
<style>
:root{--ink:#122f42;--muted:#536b78;--line:#dae4e4;--teal:#007768;--purple:#7b58a3}
*{box-sizing:border-box}
body{margin:0;background:#f3f7f6;color:var(--ink);font:14px/1.7 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
main,.wrap{width:min(1160px,94%);margin:auto}
header{background:var(--ink);color:white;padding:18px 0 28px}
.heading,nav{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px}
nav{justify-content:flex-start;gap:10px 26px;border-top:1px solid #496171;padding-top:16px;margin-top:24px}
header p,nav{color:#cbdde5}
h1,h2,h3,p{margin:0}
h1{font-size:clamp(24px,4vw,39px);margin:22px 0 5px;letter-spacing:-.03em}
h1 span{color:#97efdc}h2{font-size:21px}h2 span{color:var(--teal);font-size:14px;margin-right:13px}
h3{font-size:16px}p{color:var(--muted)}a{color:inherit;text-decoration:none}a:hover{text-decoration:underline}
button,select,summary{font:inherit;cursor:pointer;color:inherit}
button,select{border-radius:8px;border:1px solid #a5bbc2;padding:6px 12px;background:transparent}
button:hover{background:#27465a}select{background:white;border-color:var(--line);margin-left:10px}
:focus-visible{outline:3px solid #d2a029;outline-offset:3px}
main{padding:24px 0}
main>section{border:1px solid var(--line);border-radius:15px;padding:24px;background:white;margin-bottom:22px;scroll-margin-top:12px}
section>p{margin:6px 0 14px}
.cards{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:16px 0}
article{padding:16px;border:1px solid var(--line);border-radius:10px;background:#f7fbfa}
article h3{font-size:14px;color:var(--muted)}
article strong{display:block;font-size:clamp(21px,2.3vw,30px);letter-spacing:-.03em;margin:5px 0;color:var(--teal)}
article p,summary,small{font-size:13px}
.scroll{overflow:auto;border:1px solid var(--line);border-radius:9px;margin:12px 0 18px}
table{width:100%;white-space:nowrap;border-collapse:separate;border-spacing:0;text-align:right;font-size:13px}
th,td{padding:11px 14px;border-bottom:1px solid var(--line)}
th:first-child{text-align:left;position:sticky;left:0;z-index:1}
thead th{background:#eef4f5;color:var(--muted);font-size:12px}
tbody th{background:white}
tbody tr:last-child>*{border-bottom:0}
tr.v265>*{background:#e9f7f2}
small{display:block;color:var(--muted);font-size:12px;font-weight:400}
.v265 th,.new,summary{color:var(--teal)}
.v262 th,.old{color:var(--purple)}
svg{display:block;width:100%;min-width:620px;font:12px sans-serif;fill:var(--muted)}
.graph{padding:10px 0}
details{border-top:1px solid var(--line);padding-top:10px;margin-top:12px}
code{overflow-wrap:anywhere}
.note{background:#f2f7f8;border-left:3px solid #87a9ad;padding:12px 16px;font-size:13px;margin-top:12px}
@media(max-width:850px){.cards{grid-template-columns:repeat(2,minmax(0,1fr))}main>section{padding:16px}th,td{padding:9px}}
@media(max-width:520px){.cards{gap:7px}article{padding:9px}article h3,article p{font-size:12px}article strong{font-size:19px}h2{font-size:18px}main>section{padding:14px 11px}nav{font-size:13px;gap:14px}}
@media print{
@page{size:A4 landscape;margin:10mm}
body,header{background:white;color:var(--ink);font-size:11px;print-color-adjust:exact}
h1{font-size:22px;margin-top:0}header p,h1 span{color:inherit}
header,main,main>section{padding:0;border:none}.wrap,main{width:100%}
button,nav,select,label,details,header .heading{display:none}
[data-period][hidden]{display:block!important}
[data-period],#outage,#slow,#stable,#attribution,#overlap,#total{break-before:page}
table,small,thead th,.note{font-size:11px}th,td{padding:5px}
svg{width:75%;margin:auto}.scroll{overflow:visible;margin:5px 0 10px}h2,h3{break-after:avoid}
}
</style></head>
<body>
<header><div class="wrap">
<div class="heading"><b>Hermes · 决策实验室</b><div><button id="save">导出 JSON</button> <button id="print">打印 / PDF</button></div></div>
<h1><span>V2.6.5</span> 恢复放量、失效减发与渠道归因</h1>
<p>对照 V2.6.2 · 主实验 ${latest.trials} 轮 · 小流量 ${slow.trials.length} 轮 · 渠道归因 ${attribution.length} 轮 · 同金额压力测试 ${overlap.length} 轮 · 付费率下限 ${pct(floor)}</p>
<nav><a href="#summary">结果总览</a><a href="#outage">失效减发</a><a href="#details">恢复轨迹</a><a href="#slow">小流量</a><a href="#attribution">渠道归因</a><a href="#overlap">同金额压力测试</a><a href="#stable">误触发与风险</a><a href="#total">付费与净收益</a></nav>
</div></header>
<main>
<section id="summary"><h2><span>01</span>新版相对基线的表现</h2>
<div class="cards">
${card('全体恢复 · 恢复后从未回落', pct(allUsers.v265.uninterrupted / full.trials.length), '原为 ' + pct(allUsers.v262.uninterrupted / full.trials.length) + ' · 共 ' + full.trials.length + ' 轮')}
${card('失效 · 次日内完成减发', pct(cuts.v265.nextDay / failuresOnly.trials.length), '原为 ' + pct(cuts.v262.nextDay / failuresOnly.trials.length) + ' · 共 ' + failuresOnly.trials.length + ' 轮')}
${card('渠道归因 · 总体精确率', maybePct(candidate.precision), '原为 ' + maybePct(original.precision) + ' · 同金额测试另计')}
${card('主实验 · 短期净收益变化', change(latest.net, base.net), '逐日付费达标率 ' + pct(base.pass / base.periods) + ' → ' + pct(latest.pass / latest.periods))}
</div>
<h3>全体恢复 · ${full.trials.length} 轮</h3>${timings(full, false)}
<h3>仅会员恢复 · ${local.trials.length} 轮</h3>${timings(local, true)}
<p class="note">第 ${drop + 1} 天短信失效，第 ${restore + 1} 天全体或仅会员恢复。各自在对应人群内统计短信分配占比。失效前日均至少 80%，失效期连续两天不超过 20%，恢复期连续两天达到 80%，才计为成功。恢复当天记为 0 天，计到首个达标日。未成功的轮次保留在比率分母中，耗时只计算成功轮次。共同成功耗时限定为两版均成功的同一批轮次。</p>
<p>末两日均达标要求第 ${days - 1} 天和第 ${days} 天均达到 80%。恢复后从未跌破要求从首次达标到最后一天一直保持该水平。两项均以全部轮次为分母。共同成功且未回落以两版均恢复的轮次为分母。成功后回落率只看各自恢复的轮次，较晚恢复的轮次可观察时间较短。</p>
</section>
<section id="outage"><h2><span>02</span>失效后多久能减发</h2>
<p>主实验 ${failuresOnly.trials.length} 轮短信失效，含全体恢复、局部恢复和持续失效。各轮都按全体用户计算，第 ${drop + 1} 至 ${restore} 天为共同失效期。每日冻结模型，失效当天尚无当天的已结算反馈。</p>
${cutReport(failuresOnly)}
<p class="note">从失效日算起，首次连续两天短信占比不超过 20% 的首日计为减发日。失效当天算 0 天，次日算 1 天。次日内完成率分母包含所有失效轮次，不限前期流量。耗时只统计已完成的轮次，另列两版都完成的配对结果。次日起统计第 ${drop + 2} 至 ${restore} 天。</p>
</section>
<section id="details">
<div class="heading"><h2><span>03</span>按批次核对恢复和收益</h2>
<label>批次<select id="period">${periods.map(([label]) => '<option>' + label + '</option>').join('')}</select></label></div>
<p>原批次、追加批次均使用 V2.6.2 模拟归档中的随机种子。每轮 ${days} 天，恢复场景每天 ${num(full.daily)} 人。局部恢复只按会员计算放量指标，收入与付费率始终覆盖全体分配用户。</p>
${periods.map(([label, s, member]) => period(label, s, member)).join('')}
</section>
<section id="slow"><h2><span>04</span>小流量测试 · 每天 ${num(slow.daily)} 人</h2>
<p>新增 ${slow.trials.length} 轮全体失效和恢复，单独核算。减发统计包含全部轮次。恢复成功要求失效前日均短信占比达到 80%，小流量下可能达不到该条件。</p>
${cutReport(slow)}
<h3>全体恢复与全期收益</h3>
${timings(slow, false)}
${finance(slow)}
<div class="heading"><h3>每日短信占比</h3><p><b class="old">┄ V2.6.2</b>　<b class="new">━ V2.6.5</b></p></div>
${trend(slow, false)}
</section>
<section id="attribution"><h2><span>05</span>按渠道核对归因 · 金额可区分来源</h2>
<p class="note">这组模拟将自然购买和各渠道响应设为不同的固定金额，金额与来源高度相关。仅当本次触达已有校准数据时，新版才对无明确关联的订单判断是否计作渠道响应。财务结算金额和随机分配后的实际付费标签都保留。金额线索在真实业务中可能更弱，下一组单独检验所有订单同金额的情况。</p>
<p>两版均先使用同一批提前 14 天分配的校准样本，共 ${num(calibrationSize)} 人。这些用户此前没有触达记录，单独结算，排除在以下归因指标和测试收益之外。V2.6.2 的基线也包含本次校准步骤，和上次未校准的模拟结果应分开解读。</p>
<p>两版使用完全相同的 ${num(historySize)} 次随机历史分配，另有部分用户在 4 或 20 小时前已有一次触达。当前分配中有 ${num(evidence('failures'))} 次发送失败、${num(evidence('delayed'))} 次延迟至少 4 小时、${num(evidence('repeats'))} 次同渠道重复分配和 ${num(evidence('cross'))} 次跨渠道分配。几种情形可以重叠。</p>
<p>双方从送达起设置短信 24 小时、邮件 72 小时和 Push 6 小时的窗口。不触达从决策起观察 72 小时。新版在原上限内动态判断订单归属。两版收到相同的执行回执和订单，${num(evidence('events'))} 笔订单中有 ${num(evidence('linked'))} 笔带有来源决策标识。</p>
${channelsTable()}
<p>误归因由 ${falsePositives(original)} 笔变为 ${falsePositives(candidate)} 笔，漏归因由 ${misses(original)} 笔变为 ${misses(candidate)} 笔。订单归到错误触点时，错误触点计一次误归因，原触点计一次漏归因。两项不能直接相加作为出错订单数。</p>
<p class="note">真实归属由模拟器生成，每人至多一笔交易。分配数含当前和此前触达，排除不触达。正确归因须命中真实来源决策，即使同一渠道也严格区分新旧触达。准确率包含正确排除的负例。精确率看已归因中有多少正确，召回率看所有真实响应中有多少被找到，F1 取两者调和均值。全部渠道先加总计数再计算比率。</p>
<h3>独立测试 · 统一观察 10 天</h3>
<p>历史结算完成后，两版分别为同一批 ${num(testCount(attribution))} 名新用户选择路径。在共同的 10 天观察期内，按实际支付计算收益，包含自然购买和早期活动促成的订单，只扣本次触达费用。</p>
${testFinance()}
<p>测试期净收益变化 ${change(sumTest('v265', 'net'), sumTest('v262', 'net'))}。达标批次按该批实际付费率是否达到 ${pct(floor)} 统计。本实验与主实验的 24 小时收益分开核算。各渠道的转化延迟、金额和关联标识覆盖率都会影响结果。</p>
<details><summary>逐批核对付费率与净收益变化</summary>${batchFinance()}</details>
</section>
<section id="overlap"><h2><span>06</span>压力测试 · 所有订单同金额</h2>
<p>本组共 ${overlap.length} 轮，使用 ${num(overlap.reduce((n, t) => n + t.calibrationSize, 0))} 名校准用户、${num(overlap.reduce((n, t) => n + t.size, 0))} 次随机历史分配。两版将所有订单设为相同金额，无法再通过金额区分自然购买和渠道响应。归因指标按本组订单单独统计。</p>
${channelsTable(overlap)}
<h3>同金额选路测试 · 统一观察 10 天</h3>
<p>两版各为 ${num(testCount(overlap))} 名测试用户选路。将订单改为同金额也改变了不同渠道之间的收益差距，宜比较本组内两个版本的表现。</p>
${testFinance(overlap)}
<p class="note">同金额测试净收益变化 ${change(sumTest('v265', 'net', overlap), sumTest('v262', 'net', overlap))}。本组精确率、召回率和净收益均不合并到前一组归因实验或主实验。</p>
<details><summary>逐批核对同金额测试的付费率与净收益变化</summary>${batchFinance(overlap)}</details>
</section>
<section id="stable"><h2><span>07</span>误触发、探索成本与失效保护</h2>
<h3>稳定投放 · ${results.stable.trials.length} 轮，每天 ${num(results.stable.daily)} 人</h3>
${stable(results.stable)}
<h3>短信持续失效</h3>
${failures(results.sustained)}
<h3>仅会员恢复 · 非会员仍失效</h3>
${failures(local)}
<p>后段指第 ${restore + 1} 至 ${days} 天。失效人群短信率以仍受影响的用户为分母，包含探索流量。全量反弹要求全体用户短信占比减发后连续两天达到 80%。</p>
</section>
<section id="total"><h2><span>08</span>主实验 · 付费率与 24 小时净收益</h2>
${totals()}
<p>逐日达标率按轮次日计算，整轮达标率按每轮全部用户重算。全体与局部恢复均包含原批次和追加批次。净收益按各场景实际模拟流量加总，计入不触达用户，扣除渠道及优惠券成本。小流量和渠道归因实验单独核算。</p>
<p class="note">所有结果基于合成数据。相同场景两版所见用户相同，只学习各自实际选择产生的反馈。模拟场景的流量占比和用户响应可能与真实业务不同，未观测到误报也不能保证线上零误报。</p>
</section>
<p>串行模拟 · 平均 CPU 占单个逻辑核 ${pct(usage.cpuCores)} · 用时 ${num(usage.elapsedMs / 1000, 1)} 秒</p>
<p>实验指纹 <code>${data.hash}</code></p>
</main>
<script type="application/json" id="raw">${JSON.stringify(data).replaceAll('<', '\\u003c')}</script>
<script>
const selector=document.getElementById('period')
function update(){
  document.querySelectorAll('[data-period]').forEach(section=>{section.hidden=section.dataset.period!==selector.value})
}
selector.onchange=update
update()
document.getElementById('print').onclick=()=>window.print()
document.getElementById('save').onclick=()=>{
  const blob=new Blob([document.getElementById('raw').textContent],{type:'application/json'})
  const link=document.createElement('a')
  link.href=URL.createObjectURL(blob)
  link.download='learning-v265.json'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),1000)
}
</script>
</body></html>`
writeFileSync(path + '.html', html)
