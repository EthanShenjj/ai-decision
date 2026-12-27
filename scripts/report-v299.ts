// This file consumes the frozen artifact only. Reporting never starts a simulation.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { pairedDifferences } from '../lib/evaluation-stats'
import type { runAttribution } from './attribution-v299'
import type { runHourly } from './hourly-v299'
import type { runValue299 } from './history-v299'
import type { Day } from './recovery-trial'

const path = 'docs/learning-v299'
const versions = ['v295', 'v299'] as const
type Version = (typeof versions)[number]
const release = { v295: 'V2.9.5', v299: 'V2.9.9' }
type Scene =
  | 'restore'
  | 'validation'
  | 'local'
  | 'partial'
  | 'slow'
  | 'freshSmall'
  | 'freshFailed'
  | 'sparseFailure'
  | 'thinHoldout'
  | 'failedHoldout'
  | 'stable'
  | 'sustained'
  | 'independent'
  | 'independentFailure'
type Pair = { seed: number } & Record<Version, { days: Day[] }>
type Audit = ReturnType<typeof runAttribution>
type Report = {
  hash: string
  days: number
  floor: number
  drop: number
  restore: number
  usage: { cpuCores: number; elapsedMs: number }
  results: Record<Scene, { daily: number; trials: Pair[] }>
  value: ReturnType<typeof runValue299>[]
  delayed: ReturnType<typeof runValue299>[]
  aligned: ReturnType<typeof runValue299>[]
  independentOrders: Audit[]
  hourly: ReturnType<typeof runHourly>[]
  opening: ReturnType<typeof runHourly>[]
  openingHash: string
  attribution: Audit[]
  overlap: Audit[]
  unseen: Audit[]
}
const data: Report = JSON.parse(readFileSync(path + '.json', 'utf8'))
const { results, days, drop, restore, floor, hourly, usage } = data
const sum = (items: number[]) => items.reduce((a, b) => a + b, 0)
const mean = (items: number[]) => (items.length ? sum(items) / items.length : null)
const pct = (f: number) => (100 * f).toFixed(2) + '%'
const money = (n: number) =>
  '¥' + (n / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const ratio = (hits: number, n: number) => pct(hits / n) + ' <small>' + hits + '/' + n + '</small>'
const avg = (values: number[], unit = ' 天') =>
  values.length ? (Math.round(mean(values)! * 100) / 100).toFixed(2) + unit : '—'
const seen = new Set<number>()
for (const { trials, daily } of Object.values(results)) {
  assert.ok(daily > 0 && trials.length > 0)
  for (const t of trials) {
    assert.ok(!seen.has(t.seed))
    seen.add(t.seed)
    for (const v of versions) {
      assert.equal(t[v].days.length, days)
      for (const [i, d] of t[v].days.entries()) {
        assert.equal(d.members, t.v295.days[i].members)
        assert.equal(d.impaired, t.v295.days[i].impaired)
        assert.ok(d.memberSms <= Math.min(d.members, d.sms) && d.bad <= Math.min(d.sms, d.impaired))
        assert.ok(d.sms <= daily && d.paid <= daily && Number.isSafeInteger(d.net))
      }
    }
  }
}
function group(...names: Scene[]) {
  return names.flatMap((k) => results[k].trials.map((pair) => ({ ...pair, n: results[k].daily })))
}
type Group = ReturnType<typeof group>
const local = group('partial', 'local'),
  full = group('restore', 'validation')
const main = [...full, ...local, ...group('sustained', 'stable')]
const small = group('slow', 'thinHoldout', 'freshSmall'),
  failed = group('sparseFailure', 'failedHoldout', 'freshFailed')
const fresh = group('independent')
const negative = group('independentFailure')
const expanded = [...small, ...failed, ...main, ...fresh, ...negative]
const combined = [...small, ...fresh]
const samePrice = [...data.overlap, ...data.unseen]
const all = [...small, ...failed, ...main]
assert.equal(all.length, 184)
assert.equal(expanded.length, 248)
assert.equal(fresh.length, 32)
assert.equal(negative.length, 32)
assert.equal(data.aligned.length, 16)
assert.equal(hourly.length, 48)
assert.equal(data.opening.length, 32)
assert.equal(
  new Set([...data.opening, ...hourly.filter((t) => t.daily === 400)].map((t) => t.seed)).size,
  48,
)
assert.equal(data.overlap.length, 4)
assert.equal(data.unseen.length, 2)
assert.equal(new Set([...data.unseen, ...data.overlap].map((t) => t.seed)).size, 6)
assert.equal(data.attribution.length, 4)
assert.equal(data.independentOrders.length, 2)
assert.equal(new Set([...samePrice, ...data.independentOrders].map((t) => t.seed)).size, 8)
assert.equal(data.delayed.length, 16)
assert.equal(data.value.length, 16)
assert.equal(data.floor, 0.15)
assert.equal(usage.cpuCores <= 0.101, true)
assert.equal(totals(all, 'v295').people, 7660800)
assert.equal(totals(all, 'v295').net, 2459737320)
assert.equal(totals(all, 'v295').pass, 3498)
for (const pair of [...samePrice, ...data.independentOrders, ...data.attribution]) {
  assert.equal(pair.v295.screened!.orders, pair.v299.screened!.orders)
  assert.equal(pair.v295.screened!.financialCents, pair.v299.screened!.financialCents)
  assert.equal(pair.v295.byChannel.all.actual, pair.v299.byChannel.all.actual)
}
for (const t of [...data.value, ...data.delayed, ...data.aligned]) {
  assert.equal(t.v299.n, t.v295.n)
  assert.ok(t.guard.horizonBalance)
  assert.ok(t.guard.ninetyPlanned! + 1e-7 >= t.guard.ninetyReference! * 0.95)
}
const outages = [...full, ...local, ...group('sustained')]
function times(s: Group, v: Version, members = false) {
  return s.map((t) => {
    const rates = t[v].days.map((d) => (members ? d.memberSms / d.members : d.sms / t.n))
    function hit(start: number, end: number, ok: (n: number) => boolean) {
      for (let i = start; i + 1 < end; i++) if (ok(rates[i]) && ok(rates[i + 1])) return i - start
      return null
    }
    const cut = hit(drop, restore, (x) => x <= 0.2)
    const back =
      cut !== null && mean(rates.slice(0, drop))! >= 0.8 ? hit(restore, days, (x) => x >= 0.8) : null
    const held = back !== null && rates.slice(restore + back).every((x) => x >= 0.8)
    return { rates, cut, back, held }
  })
}
function totals(s: Group, v: Version) {
  const records = s.flatMap((t) => t[v].days.map((d) => ({ ...d, n: t.n })))
  const field = (k: keyof (typeof records)[number]) => sum(records.map((d) => d[k]))
  return {
    net: field('net'),
    paid: field('paid') / field('n'),
    people: field('n'),
    probes: field('probes'),
    spend: field('spend'),
    loss: field('loss'),
    pass: records.filter((d) => d.paid / d.n >= floor).length,
    total: records.length,
    alerts: records.filter((d) => d.triggered > 0).length,
  }
}
const pairRows = (label: string, values: (v: Version) => string[]) =>
  versions
    .map(
      (v) =>
        '<tr class="' +
        v +
        '"><th>' +
        label +
        '</th><td>' +
        release[v] +
        '</td>' +
        values(v)
          .map((s) => '<td>' + s + '</td>')
          .join('') +
        '</tr>',
    )
    .join('')
const table = (heads: string[], rows: string) =>
  '<div class="scroll"><table><thead><tr>' +
  ['场景', '版本', ...heads].map((x) => '<th>' + x + '</th>').join('') +
  '</tr></thead><tbody>' +
  rows +
  '</tbody></table></div>'
const defined = (x: number | null): x is number => x != null
function recovery(title: string, s: Group, members = false) {
  const a = times(s, 'v295', members),
    b = times(s, 'v299', members)
  return pairRows(title, (v) => {
    const rows = v === 'v295' ? a : b
    const back = rows.map((r) => r.back).filter(defined)
    const both = rows
      .filter((_, i) => a[i].back != null && b[i].back != null)
      .map((r) => r.back!)
      .filter(defined)
    return [
      ratio(back.length, s.length),
      avg(back),
      avg(both),
      ratio(rows.filter((r) => r.held).length, s.length),
      pct(mean(rows.flatMap((r) => r.rates.slice(restore)))!),
    ]
  })
}
function finance(title: string, s: Group) {
  return pairRows(title, (v) => {
    const x = totals(s, v),
      base = totals(s, 'v295')
    return [
      pct(x.paid),
      ratio(x.pass, x.total),
      money(x.net),
      v === 'v295' ? '—' : pct(x.net / base.net - 1),
      money((x.net * 10000) / x.people),
      pct(x.probes / x.people),
      money(x.spend),
    ]
  })
}
function intervals() {
  const groups: [string, Group][] = [
    ['全体恢复', full],
    ['仅会员恢复', local],
    ['稳定投放', group('stable')],
    ['持续失效', group('sustained')],
    ['小流量恢复 · 新样本', fresh],
    ['小流量持续失效 · 新样本', negative],
  ]
  return groups
    .map(([name, s]) => {
      const delta = s.map((t) => {
        const cash = (v: Version) => sum(t[v].days.map((d) => d.net))
        return ((cash('v299') - cash('v295')) * 10000) / (t.n * days)
      })
      const ci = pairedDifferences(delta, 0.95, groups.length)
      return (
        '<li>' +
        name +
        '（' +
        s.length +
        ' 轮）每万人净收益差 ' +
        money(mean(delta)!) +
        '，' +
        (ci ? '区间 ' + money(ci.low) + ' 至 ' + money(ci.high) : '各轮差值相同') +
        '。新版领先 ' +
        delta.filter((x) => x > 0).length +
        ' 轮。</li>'
      )
    })
    .join('')
}
function trace(label: string, s: Group, members = false) {
  const labels = Array.from({ length: days }, (_, i) => i)
  const curves = versions.map((v) => {
    const results = times(s, v, members)
    return labels.map((i) => mean(results.map((x) => x.rates[i]))!)
  })
  const x = (i: number) => 42 + (i * 730) / (days - 1)
  const y = (r: number) => 144 - r * 125
  const points = (r: number[]) => r.map((v, i) => x(i) + ',' + y(v)).join(' ')
  const lines = curves
    .map((c, i) => '<polyline class="' + versions[i] + '" points="' + points(c) + '" />')
    .join('')
  const grid = [0, 0.2, 0.8, 1]
    .map(
      (v) =>
        '<text x="0" y="' + (y(v) + 4) + '">' + 100 * v + '%</text><path d="M42 ' + y(v) + 'h730"/>',
    )
    .join('')
  const ticks = labels
    .map((i) => '<text x="' + x(i) + '" y="166" text-anchor="middle">' + (i + 1) + '</text>')
    .join('')
  return (
    '<article><h3>' +
    label +
    '</h3><svg viewBox="0 0 790 176" role="img" aria-label="' +
    label +
    '每日平均短信占比"><rect x="' +
    x(drop - 0.5) +
    '" width="' +
    (x(restore) - x(drop)) +
    '" y="19" height="125" fill="#fdf0da"/>' +
    grid +
    ticks +
    lines +
    '</svg></article>'
  )
}
function safety(label: string, s: Group, localOnly = false) {
  return pairRows(label, (v) => {
    const rows = s.flatMap((t) => t[v].days.slice(localOnly ? restore : drop + 1))
    const delays = times(s, v)
      .map((t) => t.cut)
      .filter(defined)
    const overshoot = rows.filter((d) => d.bad > 0.2 * d.impaired).length
    return [
      avg(delays),
      ratio(delays.filter((x) => x <= 1).length, s.length),
      pct(sum(rows.map((d) => d.bad)) / sum(rows.map((d) => d.impaired))),
      ratio(overshoot, rows.length),
    ]
  })
}
function hours(
  key: keyof Report['hourly'][number]['scenes'],
  label: string,
  daily: number,
  sample: 'original' | 'additional' | 'combined' = 'original',
) {
  const cohorts =
    sample === 'combined'
      ? [...hourly, ...data.opening]
      : sample === 'additional'
        ? data.opening
        : hourly
  const selected = cohorts.filter((x) => x.daily === daily)
  assert.equal(selected.length, { original: 16, additional: 32, combined: 48 }[sample])
  return pairRows(label + ' · ' + daily, (v) => {
    const pairs = selected.map((x) => x.scenes[key][v])
    const rows = pairs.flatMap((t) => t.hours)
    const delays = pairs.map((t) => t.cut).filter(defined)
    const n = sum(rows.map((x) => x.n))
    assert.equal(n, sum(selected.map((x) => x.daily)))
    return [
      ratio(delays.length, pairs.length),
      avg(delays, ' 小时'),
      [...new Set(pairs.map((p) => p.firstWindow).filter(defined))].sort().join(' / ') || '—',
      pct(sum(rows.map((d) => d.sms)) / n),
      pct(sum(rows.map((d) => d.paid)) / n),
      ratio(
        pairs.filter((p) => sum(p.hours.map((x) => x.paid)) >= floor * sum(p.hours.map((x) => x.n)))
          .length,
        pairs.length,
      ),
      money(sum(rows.map((d) => d.net))),
      String(rows.filter((x) => x.alarms > 0).length),
    ]
  })
}

function cost(label: string, s: Group) {
  return pairRows(label, (v) => {
    const t = totals(s, v),
      ref = totals(s, 'v295')
    return [
      String(t.probes),
      pct(t.probes / t.people),
      money(t.spend),
      v === 'v299' ? pct(t.spend / ref.spend - 1) : '—',
      money(t.loss),
      v === 'v299' ? pct(t.loss / ref.loss - 1) : '—',
    ]
  })
}
function longRows(list: Report['value'], label: string) {
  const reference = sum(list.map((t) => t.v280.net90))
  return (['v280', ...versions] as const)
    .map((v) => {
      const x = list.map((t) => t[v])
      const count = (key: 'n' | 'sms' | 'email' | 'paid' | 'net' | 'net30' | 'net90') =>
        sum(x.map((t) => t[key]))
      const n = count('n')
      for (const d of x) assert.equal(d.sms + d.email + d.no_action, d.n)
      const cells = [
        v === 'v280' ? 'V2.8.0' : release[v],
        pct(count('sms') / n),
        pct(count('email') / n),
        pct(count('paid') / n),
        ratio(x.filter((t) => t.paid >= t.n * floor).length, x.length),
        money(count('net') / n),
        money(count('net30') / n),
        money(count('net90') / n),
        v === 'v280' ? '—' : pct(count('net90') / reference - 1),
      ]
      return '<tr class="' + v + '"><th>' + label + '</th><td>' + cells.join('</td><td>') + '</td></tr>'
    })
    .join('')
}
const longHeads = [
  '短信占比',
  '邮件占比',
  '首日付费率',
  '批次达标率',
  '1 天人均',
  '30 天人均',
  '90 天人均',
  '90 天相对 V2.8.0',
]
function orders(list: Audit[]) {
  const channels = { sms: '短信', email: '邮件', push: 'Push', all: '合计' }
  return (
    table(
      ['正确归因', '误归因', '漏归因', '精确率', '召回率', 'F1'],
      (Object.keys(channels) as (keyof typeof channels)[])
        .map((ch) =>
          pairRows(channels[ch], (v) => {
            const count = (k: 'tp' | 'actual' | 'predicted') =>
              sum(list.map((t) => t[v].byChannel[ch][k]))
            const tp = count('tp'),
              pred = count('predicted'),
              trueN = count('actual')
            assert.ok(tp <= Math.min(pred, trueN))
            return [
              String(tp),
              String(pred - tp),
              String(trueN - tp),
              pct(tp / pred),
              pct(tp / trueN),
              pct((2 * tp) / (pred + trueN)),
            ]
          }),
        )
        .join(''),
    ) +
    '<p>独立选路测试共 ' +
    sum(list.map((t) => t.testSize)) +
    ' 人，按 10 天实际支付结算。' +
    versions
      .map(
        (v) =>
          release[v] +
          ' 付费率 ' +
          pct(sum(list.map((t) => t[v].paid)) / sum(list.map((t) => t.testSize))) +
          '，净收益 ' +
          money(sum(list.map((t) => t[v].net))),
      )
      .join('。') +
    '。</p>'
  )
}

const totalNet = { v295: totals(all, 'v295').net, v299: totals(all, 'v299').net }
const next = totals(main, 'v299')
const title = 'V2.9.9 渠道恢复、付费保护与用户价值'
const score = (label: string, value: string, hint: string) =>
  '<div><span>' + label + '</span><b>' + value + '</b><small>' + hint + '</small></div>'
const successes = (s: Group, v: Version, members = false) =>
  times(s, v, members).filter((t) => t.back !== null).length
const value90 = (v: Version) =>
  sum(data.value.map((t) => t[v].net90)) / sum(data.value.map((t) => t.v295.n))
const credit = (v: Version) => {
  const items = samePrice.map((x) => x[v].byChannel.all)
  const tp = sum(items.map((x) => x.tp))
  return {
    precision: tp / sum(items.map((x) => x.predicted)),
    recall: tp / sum(items.map((x) => x.actual)),
  }
}
const change = (s: Group) => totals(s, 'v299').net - totals(s, 'v295').net
const longChange = (k: 'net' | 'net30' | 'net90') =>
  pct(sum(data.value.map((t) => t.v299[k])) / sum(data.value.map((t) => t.v295[k])) - 1)
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>
:root{font-family:system-ui,"PingFang SC",sans-serif;color:#162f3e;background:#f2f5f5;font-variant-numeric:tabular-nums}*{box-sizing:border-box}body{margin:0}header{background:#113646;color:white;border-top:5px solid #49bcaa}main,.wrap{width:min(1160px,94%);margin:auto}header .wrap{padding:34px 4px 24px}h1{font-size:clamp(24px,4vw,40px);letter-spacing:-1.1px;margin:10px 0}h2{margin:0 0 12px;font-size:22px}h3{margin:20px 0 8px;font-size:16px}p,summary,nav,li{font-size:14px;line-height:1.8;margin:8px 0}p,small{color:#496574}header p{color:#cee1e6}.top{font-size:12px;letter-spacing:2px;color:#8fe8d6}nav{display:flex;gap:8px 21px;flex-wrap:wrap;margin-top:16px}nav a,nav button{color:white;text-decoration:underline;text-decoration-color:#578a91;text-underline-offset:5px}button{font:inherit;cursor:pointer;border:0;padding:0;background:none}main{padding:20px 0 52px}.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}.cards div,section{background:white;border:1px solid #d8e4e6;border-radius:12px;padding:22px}.cards span{font-size:13px;color:#496574}.cards b{display:block;font-size:26px;line-height:1.8;color:#026558}section{margin-top:18px;scroll-margin:12px}small{font-size:12px}.scroll{overflow:auto;margin:15px 0;max-width:100%}table{border-collapse:collapse;white-space:nowrap;font-size:13px;width:100%;text-align:right}td,th{padding:10px 11px;border-bottom:1px solid #e2eaea}th:first-child{text-align:left}thead{background:#edf2f3;color:#45606a}tr.v299{background:#ecf8f5}tr.v299 td:nth-child(2),.green,summary{color:#007666}tr.v295 td:nth-child(2),.purple{color:#7653ad}summary{cursor:pointer;font-weight:600}td small{display:block}svg{width:100%;font-size:12px;fill:#506374}polyline{fill:none;stroke-width:3;stroke-linejoin:round}polyline.v295{stroke:#8863bc;stroke-dasharray:6 4}polyline.v299{stroke:#018574}path{stroke:#dce5e6}article{margin:18px auto;max-width:840px}code{overflow-wrap:anywhere}
@media(max-width:800px){.cards{grid-template-columns:repeat(2,1fr);gap:8px}section,.cards div{padding:14px}.cards b{font-size:22px}td,th{padding:9px}main{width:96%}}
@media print{nav{display:none}main{width:100%}section,header .wrap{padding:8px}section{break-inside:avoid}table,small{font-size:10px}td,th{padding:4px}.scroll{overflow:visible}}
</style></head><body><header><div class="wrap"><div class="top">LOOPTAVI　/　HERMES 决策实验室</div>
<h1>${title}</h1>
<p>基线 V2.9.5　·　新版 V2.9.9　·　同一用户流配对模拟　·　短窗付费率目标 ${pct(floor)}</p>
<nav><a href="#recover">恢复放量</a><a href="#probe">探索成本</a><a href="#cut">首日保护</a><a href="#orders">同价归因</a><a href="#ltv">用户价值</a><a href="#finance">净收益</a><a href="learning-v299.json" download>逐轮数据</a><button onclick="window.print()">打印</button></nav>
</div></header><main>
<div class="cards">
${score('小流量恢复成功率', pct(successes(small, 'v299') / small.length), '原为 ' + pct(successes(small, 'v295') / small.length) + ' · 原 48 轮')}
${score('独立样本恢复成功率', pct(successes(fresh, 'v299') / fresh.length), '原为 ' + pct(successes(fresh, 'v295') / fresh.length) + ' · 新增 32 轮')}
${score('原 184 轮净收益变化', pct(totalNet.v299 / totalNet.v295 - 1), money(totalNet.v299 - totalNet.v295) + ' · ' + all.length + ' 轮')}
${score('长期场景人均 90 天价值', money(value90('v299')), '原为 ' + money(value90('v295')) + ' · 含首日')}
</div>
<section><h2>如何解读这次模拟</h2><ul>
<li>原 48 轮小流量恢复组净收益变化 ${money(change(small))}，探索支出变化 ${pct(totals(small, 'v299').spend / totals(small, 'v295').spend - 1)}。原 88 轮主实验净收益变化 ${money(change(main))}，两组的用户流量和恢复条件不同。</li>
<li>原六批同价订单精确率 ${pct(credit('v295').precision)} → ${pct(credit('v299').precision)}，召回率 ${pct(credit('v295').recall)} → ${pct(credit('v299').recall)}。${credit('v299').precision >= 0.8 && credit('v299').recall >= 0.8 ? '两项均达到 80%。' : '尚未同时达到 80%。'}</li>
<li>复购差异组由固定 10% 上限切换为自动平衡时，1、30、90 天人均净收益相对旧版依次变化 ${longChange('net')}、${longChange('net30')}、${longChange('net90')}。升级保留已有上限。自动平衡需在编辑器中单独开启。</li>
</ul></section>
<section id="recover"><h2>01　渠道恢复后能否持续放量</h2>
<p>第 7 天短信失效，第 14 天开始恢复，观察至第 21 天。失效前平均短信占比至少 80%，失效后连续两天不高于 20%，恢复后首次连续两天达到 80% 记为成功。耗时取连续达标的首日，仅计成功轮次。配对耗时只比较两版都成功的轮次。</p>
${table(['恢复成功', '成功轮耗时', '配对耗时', '恢复后未回落', '恢复期短信占比'], recovery('400 人 · 原 48 轮', small) + recovery('400 人 · 独立验证', fresh) + recovery('400 人 · 共 80 轮', combined) + recovery('仅会员恢复', local, true) + recovery('全体恢复', full))}
<details open><summary>查看逐日短信占比</summary><p><span class="purple">┄ V2.9.5</span>　<span class="green">━ V2.9.9</span>　浅橙色标记失效期。横轴为实验天数，各轮等权。</p>
${trace('每天 400 人 · 原 48 轮', small)}${trace('每天 400 人 · 独立验证', fresh)}${trace('每天 4,000 人 · 仅统计恢复的会员', local, true)}${trace('每天 4,000 人 · 全体恢复', full)}</details>
</section>
<section id="probe"><h2>02　探索花了多少钱</h2>
<p>探索支出按实际抽中的动作计算渠道费、短信费和实付优惠成本，已包含在净收益中。机会成本根据模拟器中常规组合与探索动作的期望净收益正差估算，不重复扣款。原有 48 轮用于开发，独立验证采用另外 32 个种子。恢复成功目标为 90%。</p>
${table(['探索次数', '探索占比', '实际支出', '支出变化', '估算机会成本', '机会成本变化'], cost('400 人恢复', small) + cost('400 人恢复 · 独立验证', fresh) + cost('400 人恢复 · 共 80 轮', combined) + cost('400 人持续失效', failed) + cost('400 人持续失效 · 独立验证', negative) + cost('400 人持续失效 · 共 80 轮', [...failed, ...negative]) + cost('主实验', main) + cost('稳定投放', group('stable')) + cost('原 184 轮', all) + cost('全部 248 轮', expanded))}
</section>
<section id="cut"><h2>03　渠道失效首日付费能否达标</h2>
<p>每档流量 16 轮，各轮按整点分批投放 24 小时。首小时短信份额至少 80%，之后连续两小时不高于 20% 即确认减发，耗时取首次达标时刻距故障发生的小时数，仅统计成功轮。触发窗口列出首次预警使用的观察时长。横线表示未观察到相应事件。</p>
${table(['首日完成减发', '平均用时', '触发窗口（小时）', '短信占比', '付费率', '日达标率', '净收益', '告警小时'], (['failure', 'payment', 'stable', 'delay', 'missing'] as const).map((k, i) => [4000, 800, 400].map((n) => hours(k, ['发送失败', '付费突降', '正常渠道', '付款延迟', '突降缺反馈'][i], n)).join('')).join(''))}
<p>失败场景按未送达不计费，保留自然付费。突降场景的短信付费率降到 3.5%，全天订单中 72% 在首小时发生。模拟每小时结算一次。实际速度取决于完整反馈到达时间、批次密度和模型刷新频率，保护仅影响后续新分配。首日达标按每轮全天付费率达到 15% 计算，400 人付费突降场景目标为 70% 的轮次达标。付款延迟组仅将前三批首小时反馈占比降到 50%，渠道本身保持正常。缺少反馈时沿用已有模型。</p>
<h3>每天 400 人 · 新增 32 轮独立验证</h3>
<p>固定版本和付费目标，单独复核 16 轮原样本的表现。延迟场景中的减发计为误减发。</p>
${table(['首日完成减发', '平均用时', '触发窗口（小时）', '短信占比', '付费率', '日达标率', '净收益', '告警小时'], (['failure', 'payment', 'stable', 'delay', 'missing'] as const).map((k, i) => hours(k, ['发送失败', '付费突降', '正常渠道', '付款延迟', '突降缺反馈'][i], 400, 'additional')).join(''))}
<h3>每天 400 人 · 原样本与新增样本合计 48 轮</h3>
${table(['首日完成减发', '平均用时', '触发窗口（小时）', '短信占比', '付费率', '日达标率', '净收益', '告警小时'], (['failure', 'payment', 'stable', 'delay', 'missing'] as const).map((k, i) => hours(k, ['发送失败', '付费突降', '正常渠道', '付款延迟', '突降缺反馈'][i], 400, 'combined')).join(''))}
<h3>仅按日反馈时的减发与误放量</h3>
${table(['平均减发用时', '次日内减发', '仍失效人群短信占比', '失效人群短信超过 20% 的天数'], safety('主实验故障组', outages) + safety('会员恢复后的非会员', local, true) + safety('400 人持续失效', failed) + safety('400 人持续失效 · 独立验证', negative))}
<p>日级结果从失效次日统计仍失效人群。非会员单列只取会员恢复后的 8 天，减发耗时沿用该轮全体。稳定组出现恢复或衰减信号的天数从 ${totals(group('stable'), 'v295').alerts} 变为 ${totals(group('stable'), 'v299').alerts}。</p>
</section>
<section id="orders"><h2>04　同金额订单是否归到正确触点</h2>
<p>每笔订单固定 15 元。按模拟器保留的真实决策标识核对，即使渠道相同，错认新旧触点也算归因错误。精确率以归到该渠道的订单为分母，召回率以真实响应为分母。两版使用相同的校准历史，财务保留原始订单。目标为精确率和召回率均达到 80%。</p>
<h3>原六批同价订单合计</h3>
${orders(samePrice)}
<details><summary>原报告前四批同价用户</summary>${orders(data.overlap)}</details>
<details><summary>原报告后两批同价用户</summary>${orders(data.unseen)}</details>
<h3>两批独立新增同价用户</h3>
<p>分别重新生成校准、归因和独立选路样本，两个版本都从头运行。校准使用带标识的真实响应和未触达对照的时间分布。超出模型推断的有效时段后，还需同金额的明确关联订单支持，且对照组在相应时段的自然付款较少。筛选只影响触点认领，不改变财务账本。</p>
${orders(data.independentOrders)}
<details><summary>查看全部八批同价用户</summary>${orders([...samePrice, ...data.independentOrders])}</details>
<details><summary>核对金额能区分来源时的表现</summary>${orders(data.attribution)}</details></section>
<section id="ltv"><h2>05　1、30、90 天累计用户价值</h2>
<p>各 16 轮，每轮 2,000 人。三版使用同一组 480 条满 90 天的随机历史。短信首日付费率较高。复购分散组邮件在第 20 天和第 60 天有复购优势，复购集中组邮件仅在第 60 天有优势，方向一致组由短信获得复购优势。V2.9.5 的两个上限均为 10%，V2.9.9 采用自动平衡。</p>
${table(longHeads, longRows(data.value, '复购分散') + longRows(data.delayed, '复购集中') + longRows(data.aligned, '方向一致'))}
<p>金额按全部用户平均，含未付费用户，三个时间点均从首日累计，不能相加。自动模式以同一付费约束下的长期方案为参考，目标是让预计 90 天净收益损失不超过 5%，为复购预测误差留出一个标准误。可行的付费率目标优先。表中另用 V2.8.0 作为实际回款参照，实测结果受抽样波动和预测误差影响。</p>
</section>
<section id="finance"><h2>06　短窗付费与整体净收益</h2>
<p>主实验沿用历史 ${main.length} 轮，每版 ${next.people.toLocaleString('zh-CN')} 次决策。日达标率按付费率达到 ${pct(floor)} 的天数计算。净收益已扣短信费、邮件费和实付优惠成本，探索费用是其中一部分。原 184 轮包含主实验及原有小流量样本，共 ${all.length} 轮、每版 ${totals(all, 'v299').people.toLocaleString('zh-CN')} 次决策。新增 64 轮小流量独立验证后为 248 轮。小时级、归因和长期场景独立统计，不并入日级净收益。</p>
${table(['实际付费率', '日达标率', '累计净收益', '净收益变化', '每万人净收益', '探索占比', '探索费用'], finance('主实验合计', main) + finance('全体恢复', full) + finance('仅会员恢复', local) + finance('持续失效', group('sustained')) + finance('稳定投放', group('stable')) + finance('400 人恢复', small) + finance('400 人持续失效', failed) + finance('原 184 轮', all) + finance('新增 64 轮', [...fresh, ...negative]) + finance('全部 248 轮', expanded))}
<details><summary>各场景的收益变化有多稳定</summary>
<p>逐轮计算新版减旧版的每万人净收益差，按独立种子配对估计 t 区间，并对 6 组结果做 Bonferroni 校正，整体置信水平 95%。区间包括零时，样本不足以判断收益变化方向。区间只反映给定模拟设定下的随机波动。</p><ul>${intervals()}</ul></details>
<details><summary>实验边界和复核方式</summary><p>使用相同种子、用户特征与潜在订单配对。已归档场景逐组重跑首个旧版样本并严格核对，其余旧版复用原始结果。新场景重跑两个版本。日级场景每天只更新一次，探索上限 2%。归因实验按价格场景复跑第一组基线。其他独立实验重跑两版。所有收益均为模拟值。</p>
<p>本报告计入的模拟用时 ${(usage.elapsedMs / 1000).toFixed(1)} 秒，平均使用 ${usage.cpuCores.toFixed(3)} 个逻辑核。指纹 <code>${data.openingHash}</code></p></details>
</section></main></body></html>`
assert.ok(!/NaN|Infinity|undefined/.test(html))
writeFileSync(path + '.html', html)
console.log(
  'generated',
  path + '.html',
  seen.size,
  'daily pairs',
  next.people,
  'primary assignments per arm',
)
