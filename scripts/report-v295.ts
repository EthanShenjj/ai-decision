// This file consumes the frozen artifact only. Reporting never starts a simulation.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { pairedDifferences } from '../lib/evaluation-stats'
import type { runAttribution } from './attribution-v295'
import type { runHourly } from './hourly-v295'
import type { runBudget } from './budget-v295'
import type { runHistory, runValue } from './history-v295'
import type { Day } from './recovery-trial'

const path = 'docs/learning-v295'
const versions = ['v280', 'v295'] as const
type Version = (typeof versions)[number]
const release = { v280: 'V2.8.0', v295: 'V2.9.5' }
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
type Pair = { seed: number } & Record<Version, { days: Day[] }>
type Audit = ReturnType<typeof runAttribution>
type Report = {
  hash: string
  days: number
  floor: number
  drop: number
  restore: number
  hourlyArchive?: string
  usage: { cpuCores: number; elapsedMs: number }
  results: Record<Scene, { daily: number; trials: Pair[] }>
  value: ReturnType<typeof runValue>[]
  delayed: ReturnType<typeof runValue>[]
  budgets: ReturnType<typeof runBudget>[]
  history: ReturnType<typeof runHistory>[]
  hourly: ReturnType<typeof runHourly>[]
  attribution: Audit[]
  overlap: Audit[]
  unseen: Audit[]
}
const data: Report = JSON.parse(readFileSync(path + '.json', 'utf8'))
const { results, days, drop, restore, floor, history, hourly, usage } = data
const sum = (items: number[]) => items.reduce((a, b) => a + b, 0)
const mean = (items: number[]) => (items.length ? sum(items) / items.length : null)
const pct = (f: number) => (100 * f).toFixed(2) + '%'
const money = (n: number) =>
  '¥' + (n / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const ratio = (hits: number, n: number) => pct(hits / n) + ' <small>' + hits + '/' + n + '</small>'
const avg = (values: number[], unit = ' 天') => (values.length ? mean(values)!.toFixed(2) + unit : '—')
const seen = new Set<number>()
for (const { trials, daily } of Object.values(results)) {
  assert.ok(daily > 0 && trials.length > 0)
  for (const t of trials) {
    assert.ok(!seen.has(t.seed))
    seen.add(t.seed)
    for (const v of versions) {
      assert.equal(t[v].days.length, days)
      for (const [i, d] of t[v].days.entries()) {
        assert.equal(d.members, t.v280.days[i].members)
        assert.equal(d.impaired, t.v280.days[i].impaired)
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
const prior = [...main, ...group('slow', 'thinHoldout', 'sparseFailure', 'failedHoldout')]
const all = [...small, ...failed, ...main]
assert.equal(all.length, 184)
assert.equal(history.length, 16)
assert.equal(hourly.length, 48)
assert.equal(data.overlap.length, 4)
assert.equal(data.unseen.length, 2)
assert.equal(new Set([...data.unseen, ...data.overlap].map((t) => t.seed)).size, 6)
assert.equal(data.attribution.length, 4)
assert.equal(data.budgets.length, 8)
assert.equal(data.delayed.length, 16)
assert.equal(data.value.length, 16)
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
  const a = times(s, 'v280', members),
    b = times(s, 'v295', members)
  return pairRows(title, (v) => {
    const rows = v === 'v280' ? a : b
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
      base = totals(s, 'v280')
    return [
      pct(x.paid),
      ratio(x.pass, x.total),
      money(x.net),
      v === 'v280' ? '—' : pct(x.net / base.net - 1),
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
    ['小流量恢复 · 新样本', group('freshSmall')],
    ['小流量持续失效 · 新样本', group('freshFailed')],
  ]
  return groups
    .map(([name, s]) => {
      const delta = s.map((t) => {
        const cash = (v: Version) => sum(t[v].days.map((d) => d.net))
        return ((cash('v295') - cash('v280')) * 10000) / (t.n * days)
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
function hours(key: keyof Report['hourly'][number]['scenes'], label: string, daily: number) {
  const selected = hourly.filter((x) => x.daily === daily)
  assert.equal(selected.length, 16)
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
      ref = totals(s, 'v280')
    return [
      String(t.probes),
      pct(t.probes / t.people),
      money(t.spend),
      v === 'v295' ? pct(t.spend / ref.spend - 1) : '—',
      money(t.loss),
      v === 'v295' ? pct(t.loss / ref.loss - 1) : '—',
    ]
  })
}
function historic(key: Exclude<keyof Report['history'][number], 'seed'>, label: string) {
  return pairRows(label, (v) => {
    const x = history.map((row) => row[key][v])
    const n = sum(x.map((o) => o.n))
    return [
      String(mean(x.map((o) => o.donorN))!.toFixed(0)),
      pct(sum(x.map((o) => o.sms)) / n),
      pct(sum(x.map((o) => o.email)) / n),
      pct(sum(x.map((o) => o.paid)) / n),
      ratio(x.filter((o) => o.paid >= floor * o.n).length, x.length),
      money(sum(x.map((o) => o.net)) / n),
      money(sum(x.map((o) => o.net))),
    ]
  })
}
function budgetRows(key: 'sms' | 'email', label: string) {
  return pairRows(label, (v) => {
    const x = data.budgets.map((t) => t.scenes[key][v]),
      n = sum(x.map((t) => t.n))
    for (const [i, day] of x.entries()) {
      assert.equal(day.sms + day.email + day.no_action, day.n)
      assert.ok(day.spent <= data.budgets[i].budget)
    }
    return [
      pct(sum(x.map((t) => t.sms)) / n),
      pct(sum(x.map((t) => t.email)) / n),
      pct(sum(x.map((t) => t.no_action)) / n),
      money(mean(x.map((t) => t.spent))!),
      pct(sum(x.map((t) => t.paid)) / n),
      ratio(x.filter((o) => o.paid >= floor * o.n).length, x.length),
      money(sum(x.map((t) => t.net))),
    ]
  })
}
function longRows(list: Report['value']) {
  const options = ['base', '0', '500', '1000', '1500', '2000']
  return options
    .map((k) => {
      const x = list.map((t) => (k === 'base' ? t.v280 : t.v295[k]))
      const add = (
        key: keyof Pick<(typeof x)[number], 'n' | 'sms' | 'email' | 'paid' | 'net' | 'net30' | 'net90'>,
      ) => sum(x.map((t) => t[key]))
      const n = add('n')
      for (const d of x) assert.equal(d.sms + d.email + d.no_action, d.n)
      const out = [
        k === 'base' ? release.v280 : release.v295,
        pct(add('sms') / n),
        pct(add('email') / n),
        pct(add('paid') / n),
        ratio(x.filter((t) => t.paid >= t.n * floor).length, x.length),
        money(add('net') / n),
        money(add('net30') / n),
        money(add('net90') / n),
        money(add('net90')),
      ]
      return (
        '<tr class="' +
        (k === 'base' ? 'v280' : k === '1000' ? 'v295' : '') +
        '"><th>' +
        (k === 'base' ? '原策略' : Number(k) / 100 + '%' + (k === '1000' ? ' · 默认' : '')) +
        '</th><td>' +
        out.join('</td><td>') +
        '</td></tr>'
      )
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
  '90 天净收益',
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

const totalNet = { v280: totals(all, 'v280').net, v295: totals(all, 'v295').net }
const next = totals(main, 'v295')
const title = 'V2.9.5 决策效果与成本评估'
const score = (label: string, value: string, hint: string) =>
  '<div><span>' + label + '</span><b>' + value + '</b><small>' + hint + '</small></div>'
const successes = (s: Group, v: Version, members = false) =>
  times(s, v, members).filter((t) => t.back !== null).length
const value90 = (v: Version) =>
  sum(data.value.map((t) => (v === 'v280' ? t.v280 : t.v295['1000']).net90)) /
  sum(data.value.map((t) => t.v280.n))
const credit = (v: Version) => {
  const items = data.overlap.map((x) => x[v].byChannel.all)
  const tp = sum(items.map((x) => x.tp))
  return {
    precision: tp / sum(items.map((x) => x.predicted)),
    recall: tp / sum(items.map((x) => x.actual)),
  }
}
const change = (s: Group) => totals(s, 'v295').net - totals(s, 'v280').net
const longChange = (k: 'net' | 'net30' | 'net90') =>
  pct(sum(data.value.map((t) => t.v295['1000'][k])) / sum(data.value.map((t) => t.v280[k])) - 1)
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>
:root{font-family:system-ui,"PingFang SC",sans-serif;color:#162f3e;background:#f2f5f5;font-variant-numeric:tabular-nums}*{box-sizing:border-box}body{margin:0}header{background:#113646;color:white;border-top:5px solid #49bcaa}main,.wrap{width:min(1160px,94%);margin:auto}header .wrap{padding:34px 4px 24px}h1{font-size:clamp(24px,4vw,40px);letter-spacing:-1.1px;margin:10px 0}h2{margin:0 0 12px;font-size:22px}h3{margin:20px 0 8px;font-size:16px}p,summary,nav,li{font-size:14px;line-height:1.8;margin:8px 0}p,small{color:#496574}header p{color:#cee1e6}.top{font-size:12px;letter-spacing:2px;color:#8fe8d6}nav{display:flex;gap:8px 21px;flex-wrap:wrap;margin-top:16px}nav a,nav button{color:white;text-decoration:underline;text-decoration-color:#578a91;text-underline-offset:5px}button{font:inherit;cursor:pointer;border:0;padding:0;background:none}main{padding:20px 0 52px}.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}.cards div,section{background:white;border:1px solid #d8e4e6;border-radius:12px;padding:22px}.cards span{font-size:13px;color:#496574}.cards b{display:block;font-size:26px;line-height:1.8;color:#026558}section{margin-top:18px;scroll-margin:12px}small{font-size:12px}.scroll{overflow:auto;margin:15px 0;max-width:100%}table{border-collapse:collapse;white-space:nowrap;font-size:13px;width:100%;text-align:right}td,th{padding:10px 11px;border-bottom:1px solid #e2eaea}th:first-child{text-align:left}thead{background:#edf2f3;color:#45606a}tr.v295{background:#ecf8f5}tr.v295 td:nth-child(2),.green,summary{color:#007666}tr.v280 td:nth-child(2),.purple{color:#7653ad}summary{cursor:pointer;font-weight:600}td small{display:block}svg{width:100%;font-size:12px;fill:#506374}polyline{fill:none;stroke-width:3;stroke-linejoin:round}polyline.v280{stroke:#8863bc;stroke-dasharray:6 4}polyline.v295{stroke:#018574}path{stroke:#dce5e6}article{margin:18px auto;max-width:840px}code{overflow-wrap:anywhere}
@media(max-width:800px){.cards{grid-template-columns:repeat(2,1fr);gap:8px}section,.cards div{padding:14px}.cards b{font-size:22px}td,th{padding:9px}main{width:96%}}
@media print{nav{display:none}main{width:100%}section,header .wrap{padding:8px}section{break-inside:avoid}table,small{font-size:10px}td,th{padding:4px}.scroll{overflow:visible}}
</style></head><body><header><div class="wrap"><div class="top">LOOPTAVI　/　HERMES 决策实验室</div>
<h1>${title}</h1>
<p>基线 V2.8.0　·　新版 V2.9.5　·　同一用户流配对模拟　·　短窗付费率目标 ${pct(floor)}</p>
<nav><a href="#recover">恢复放量</a><a href="#probe">探索成本</a><a href="#cut">故障减发</a><a href="#orders">同价归因</a><a href="#value">新画布</a><a href="#ltv">用户价值</a><a href="#budget">共享预算</a><a href="#finance">净收益</a><a href="learning-v295.json" download>逐轮数据</a><button onclick="window.print()">打印</button></nav>
</div></header><main>
<div class="cards">
${score('小流量恢复成功率', pct(successes(small, 'v295') / small.length), '原为 ' + pct(successes(small, 'v280') / small.length) + ' · 每天 400 人')}
${score('局部恢复成功率', pct(successes(local, 'v295', true) / local.length), '原为 ' + pct(successes(local, 'v280', true) / local.length) + ' · 仅会员恢复')}
${score('全部日级净收益变化', pct(totalNet.v295 / totalNet.v280 - 1), money(totalNet.v295 - totalNet.v280) + ' · ' + all.length + ' 轮')}
${score('长期场景人均 90 天价值', money(value90('v295')), '原为 ' + money(value90('v280')) + ' · 含首日')}
</div>
<section><h2>如何解读这次模拟</h2><ul>
<li>小流量恢复组净收益变化 ${money(change(small))}，探索支出变化 ${pct(totals(small, 'v295').spend / totals(small, 'v280').spend - 1)}。原 88 轮主实验净收益变化 ${money(change(main))}，两组的用户流量和恢复条件不同。</li>
<li>同价订单精确率 ${pct(credit('v280').precision)} → ${pct(credit('v295').precision)}，召回率 ${pct(credit('v280').recall)} → ${pct(credit('v295').recall)}。${credit('v295').precision >= 0.8 && credit('v295').recall >= 0.8 ? '两项均达到 80%。' : '尚未同时达到 80%。'}</li>
<li>复购差异组采用默认 10% 保护时，1、30、90 天人均净收益相对旧版依次变化 ${longChange('net')}、${longChange('net30')}、${longChange('net90')}。请按画布的回款周期选择上限。</li>
</ul></section>
<section id="recover"><h2>01　渠道恢复后能否持续放量</h2>
<p>第 7 天短信失效，第 14 天开始恢复，观察至第 21 天。失效前平均短信占比至少 80%，失效后连续两天不高于 20%，恢复后首次连续两天达到 80% 记为成功。耗时取连续达标的首日，仅计成功轮次。配对耗时只比较两版都成功的轮次。</p>
${table(['恢复成功', '成功轮耗时', '配对耗时', '恢复后未回落', '恢复期短信占比'], recovery('400 人 · 原两批', group('slow', 'thinHoldout')) + recovery('400 人 · 独立新样本', group('freshSmall')) + recovery('400 人 · 合并', small) + recovery('仅会员恢复', local, true) + recovery('全体恢复', full))}
<details open><summary>查看逐日短信占比</summary><p><span class="purple">┄ V2.8.0</span>　<span class="green">━ V2.9.5</span>　浅橙色标记失效期。横轴为实验天数，各轮等权。</p>
${trace('每天 400 人', small)}${trace('每天 4,000 人 · 仅统计恢复的会员', local, true)}${trace('每天 4,000 人 · 全体恢复', full)}</details>
</section>
<section id="probe"><h2>02　探索花了多少钱</h2>
<p>探索支出按实际抽中的动作计算渠道费、短信费和实付优惠成本，已包含在净收益中。机会成本根据模拟器中常规组合与探索动作的期望净收益正差估算，不重复扣款。原两批用于开发，独立新样本采用另外 16 个种子。恢复成功目标为 90%。</p>
${table(['探索次数', '探索占比', '实际支出', '支出变化', '估算机会成本', '机会成本变化'], cost('400 人恢复', small) + cost('400 人恢复 · 新样本', group('freshSmall')) + cost('400 人持续失效', failed) + cost('原 152 轮', prior) + cost('主实验', main) + cost('稳定投放', group('stable')) + cost('全部日级场景', all))}
</section>
<section id="cut"><h2>03　渠道失效后多久减发</h2>
<p>每档流量 16 轮，各轮按整点分批投放 24 小时。首小时短信份额至少 80%，之后连续两小时不高于 20% 即确认减发，耗时取首次达标时刻距故障发生的小时数，仅统计成功轮。触发窗口列出首次预警使用的观察时长。横线表示未观察到相应事件。</p>
${table(['首日完成减发', '平均用时', '触发窗口（小时）', '短信占比', '付费率', '日达标率', '净收益', '告警小时'], (['failure', 'payment', 'stable', 'missing'] as const).map((k, i) => [4000, 800, 400].map((n) => hours(k, ['发送失败', '付费突降', '正常渠道', '突降缺反馈'][i], n)).join('')).join(''))}
<p>失败场景按未送达不计费，保留自然付费。突降场景的短信付费率降到 3.5%，全天订单中 72% 在首小时发生。实际速度取决于完整反馈到达时间与批次密度。缺少反馈时沿用已有模型。</p>
<h3>仅按日反馈时的减发与误放量</h3>
${table(['平均减发用时', '次日内减发', '仍失效人群短信占比', '失效人群短信超过 20% 的天数'], safety('主实验故障组', outages) + safety('会员恢复后的非会员', local, true) + safety('400 人持续失效', failed))}
<p>日级结果从失效次日统计仍失效人群。非会员单列只取会员恢复后的 8 天，减发耗时沿用该轮全体。稳定组出现恢复或衰减信号的天数从 ${totals(group('stable'), 'v280').alerts} 变为 ${totals(group('stable'), 'v295').alerts}。</p>
</section>
<section id="orders"><h2>04　同金额订单是否归到正确触点</h2>
<p>每笔订单固定 15 元。按模拟器保留的真实决策标识核对，即使渠道相同，错认新旧触点也算归因错误。精确率以归到该渠道的订单为分母，召回率以真实响应为分母。两版使用相同的校准历史，财务保留原始订单。目标为精确率和召回率均达到 80%。</p>
${orders(data.overlap)}
<p>前四批中，新版有 ${sum(data.overlap.map((t) => t.v295.screened?.ambiguousTiming ?? 0))} 笔因同价时延证据而暂不认领，不能将所有暂不认领订单视为真实自然购买。</p>
<h3>独立验证 · 两批全新同价用户</h3>
<p>前四批用于比较和修订归因规则。下表另用两组全新种子重新生成校准数据、归因样本和测试用户，两版均从头运行。单列独立结果，避免把开发样本的效果当作新用户表现。</p>
${orders(data.unseen)}
<details><summary>核对金额能区分来源时的表现</summary>${orders(data.attribution)}</details></section>
<section id="value"><h2>05　新画布与订单对账</h2>
<p>每个场景 ${history.length} 轮，每轮 2,000 人。每个来源有 240 条已结算随机记录。相近来源取 7 天前的历史，过期倾向测试使用 145 天前结论相反的来源。平票场景提供两个同样新、方向相反的来源。分群不符场景仅有会员历史，测试人群均为非会员。</p>
${table(['每轮借入样本', '短信占比', '邮件占比', '首日付费率', '批次达标率', '首日人均', '首日净收益'], historic('cold', '两个来源一致') + historic('conflict', '一新一旧冲突') + historic('negative', '一新两旧冲突') + historic('tie', '同龄来源冲突') + historic('unmatched', '来源分群不符') + historic('cost', '短信订单额外扣费'))}
<p>对账组使用同画布历史，每笔短信付费订单有 10 元退款和 3 元履约费。两版评估时均按实际回款结算。V2.9.5 能用对账结果更新训练，原始支付事件保留。未接入额外费用时无法推断真实退款。</p></section>
<section id="ltv"><h2>06　首日与 30、90 天累计用户价值</h2>
<p>每种场景每档 16 轮，每轮 2,000 人。两版都能读取同画布 480 条满 90 天的历史。只有邮件能提高后续复购。短窗和 30 天的预计净收益损失分别相对满足同一付费约束的短期参考分流计算。下表两项设为相同上限，绿色行是默认值。实际回款会因预测误差与抽样波动偏离上限。</p>
<h3>第 20 天和第 60 天均有复购优势</h3>
${table(longHeads, longRows(data.value))}
<h3>复购优势集中在第 60 天</h3>
${table(longHeads, longRows(data.delayed))}
<p>金额按全部入组用户平均，含未付费用户，三个时间点均从首日累计。人均金额不能相加。0% 档仍保留探索，属于本版的短期参考。缺少完整 30 天标签时只执行短窗保护。若付费目标与收益约束冲突，优先保留可行的付费分流。</p>
</section>
<section id="budget"><h2>07　相同日预算下如何分配渠道</h2>
<p>每种场景 8 天，每天 1,200 人，合计日限额 96 元。旧版短信、邮件各 48 元，新版共用 96 元。每条短信预占 0.20 元，每封邮件预占 0.05 元，核销成本仅在实际净收益里扣除。单列该实验，避免把预算配置变化混入主实验。</p>
${table(['短信占比', '邮件占比', '不触达', '日均预占', '付费率', '日达标率', '累计净收益'], budgetRows('sms', '短信转化较高') + budgetRows('email', '邮件转化较高'))}
</section>
<section id="finance"><h2>08　短窗付费与整体净收益</h2>
<p>主实验沿用历史 ${main.length} 轮，每版 ${next.people.toLocaleString('zh-CN')} 次决策。日达标率按付费率达到 ${pct(floor)} 的天数计算。净收益已扣短信费、邮件费和实付优惠成本，探索费用是其中一部分。原 152 轮包含主实验及原有小流量样本。全部日级场景另外包含 32 轮独立小流量验证，共 ${all.length} 轮、每版 ${totals(all, 'v295').people.toLocaleString('zh-CN')} 次决策。小时级、迁移、归因、预算和长期场景独立统计。</p>
${table(['实际付费率', '日达标率', '累计净收益', '净收益变化', '每万人净收益', '探索占比', '探索费用'], finance('主实验合计', main) + finance('全体恢复', full) + finance('仅会员恢复', local) + finance('持续失效', group('sustained')) + finance('稳定投放', group('stable')) + finance('400 人恢复', small) + finance('400 人持续失效', failed) + finance('原 152 轮', prior) + finance('全部日级场景', all))}
<details><summary>各场景的收益变化有多稳定</summary>
<p>逐轮计算新版减旧版的每万人净收益差，按独立种子配对估计 t 区间，并对 6 组结果做 Bonferroni 校正，整体置信水平 95%。区间包括零时，样本不足以判断收益变化方向。区间只反映给定模拟设定下的随机波动。</p><ul>${intervals()}</ul></details>
<details><summary>实验边界和复核方式</summary><p>使用相同种子、用户特征与潜在订单配对。已归档场景逐组重跑首个旧版样本并严格核对，其余旧版复用原始结果。新场景重跑两个版本。日级场景每天只更新一次，探索上限 2%。归因实验按价格场景复跑第一组基线。其他独立实验重跑两版。所有收益均为模拟值。</p>
<p>${data.hourlyArchive ? '小时实验沿用同一模型的归档结果，每档重跑首轮核对，另外 45 轮的历史运行时间未重复计入。' : ''}本报告计入的模拟用时 ${(usage.elapsedMs / 1000).toFixed(1)} 秒，平均使用 ${usage.cpuCores.toFixed(3)} 个逻辑核。指纹 <code>${data.hash}</code></p></details>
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
