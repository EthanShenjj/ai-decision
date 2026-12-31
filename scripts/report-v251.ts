import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { pairedDifferences } from '../lib/evaluation-stats'

// Read only the paired replay. Generating the report never starts a simulation.
const path = 'docs/learning-v251'
const names = { v250: 'V2.5.0', v251: 'V2.5.1' } as const
const scenarios = {
  restore: '原批次恢复',
  holdout: '复核批次恢复',
  validation: '独立验证批次恢复',
  stable: '稳定投放',
  sustained: '持续失效',
  partial: '仅会员恢复',
} as const
type Version = keyof typeof names
type Scene = keyof typeof scenarios
type Day = Record<
  | 'sms'
  | 'paid'
  | 'net'
  | 'probes'
  | 'loss'
  | 'spend'
  | 'drift'
  | 'recovered'
  | 'pooled'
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
}
const data: Experiment = JSON.parse(readFileSync(path + '.json', 'utf8'))
const { days, drop, restore, floor, usage, results } = data
const versions = Object.keys(names) as Version[]
const scenes = Object.keys(scenarios) as Scene[]
assert.ok(drop > 0 && restore >= drop + 2 && days >= restore + 2 && floor > 0 && floor <= 1)
assert.match(data.hash, /^[a-f0-9]+$/i)
for (const scene of scenes) {
  const { daily, trials } = results[scene]
  assert.ok(Number.isSafeInteger(daily) && daily > 0 && trials.length > 0)
  assert.equal(new Set(trials.map((t) => t.seed)).size, trials.length)
  for (const trial of trials) {
    assert.ok(Number.isSafeInteger(trial.seed))
    for (const v of versions) {
      assert.equal(trial[v].days.length, days)
      for (const d of trial[v].days) {
        for (const x of [
          d.sms,
          d.paid,
          d.probes,
          d.drift,
          d.recovered,
          d.pooled,
          d.bad,
          d.impaired,
          d.triggered,
        ])
          assert.ok(Number.isSafeInteger(x) && x >= 0 && x <= daily)
        assert.ok(
          d.bad <= d.impaired &&
            d.triggered >= Math.max(d.drift, d.recovered) &&
            d.triggered <= d.drift + d.recovered,
        )
        assert.ok(
          d.bad <= d.sms && d.spend >= 0 && d.loss >= 0 && Number.isFinite(d.net + d.spend + d.loss),
        )
      }
    }
  }
}
const full = {
  daily: results.restore.daily,
  trials: [...results.restore.trials, ...results.holdout.trials, ...results.validation.trials],
}
assert.equal(full.daily, results.holdout.daily)
assert.equal(full.daily, results.validation.daily)
assert.equal(new Set(full.trials.map((t) => t.seed)).size, full.trials.length)

const num = (x: number, digits = 0) =>
  x.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
const pct = (x: number) => num(100 * x, 2) + '%'
const amount = (cents: number) => '¥' + num(cents / 100, 2)
const signed = (x: number, unit: string) => (x > 0 ? '+' : '') + num(x, 2) + unit
const ratio = (n: number, total: number) =>
  pct(n / total) + '<small>' + num(n) + ' / ' + num(total) + '</small>'
const sum = (rows: Day[], k: keyof Day) => rows.reduce((a, d) => a + d[k], 0)
const mean = (values: number[]) => values.reduce((s, v) => s + v, 0) / values.length
const time = (values: number[]) => (values.length ? num(mean(values), 2) + ' 天' : '—')
const row = (v: Version, cells: string[]) =>
  `<tr class="${v}"><th scope="row">${names[v]}</th>${cells.map((c) => '<td>' + c + '</td>').join('')}</tr>`
const table = (label: string, headings: string[], rows: string[]) =>
  `<div class="scroll" role="region" tabindex="0" aria-label="${label}"><table><thead><tr>${headings.map((h) => '<th scope="col">' + h + '</th>').join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`

// Require the same strategy to throttle first. Staying on a failed channel
// cannot earn a zero-day recovery. The final single day cannot certify a pair.
function timing(rows: Day[], n: number) {
  const hit = (start: number, end: number, match: (sms: number) => boolean) => {
    for (let i = start; i + 1 < end; i++)
      if (match(rows[i].sms / n) && match(rows[i + 1].sms / n)) return i - start
    return null
  }
  const cut =
    sum(rows.slice(0, drop), 'sms') / (n * drop) >= 0.8 ? hit(drop, restore, (v) => v <= 0.2) : null
  const resume = cut == null ? null : hit(restore, days, (v) => v >= 0.8)
  return { cut, resume }
}
function recovery(s: Sample) {
  const paired = s.trials.map((t) => ({
    v250: timing(t.v250.days, s.daily),
    v251: timing(t.v251.days, s.daily),
  }))
  const both = paired.filter((t) => t.v250.resume != null && t.v251.resume != null)
  const stats = (v: Version) => {
    const success = paired.flatMap((t) => t[v].resume ?? [])
    const cut = paired.flatMap((t) => t[v].cut ?? [])
    const matched = both.map((t) => t[v].resume!)
    return { success, cut, matched, rate: success.length / paired.length }
  }
  return { v250: stats('v250'), v251: stats('v251') }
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
function timings(s: Sample) {
  const r = recovery(s)
  const n = s.trials.length
  return table(
    '短信减发与恢复',
    [
      '版本',
      '减发成功',
      '减发耗时',
      '恢复成功率',
      '未恢复轮次',
      '成功轮次耗时',
      '双方均成功的耗时',
      '末两日仍 ≥80%',
    ],
    versions.map((v) => {
      const t = r[v]
      const retained = s.trials.filter(
        (trial) =>
          timing(trial[v].days, s.daily).resume != null &&
          trial[v].days.slice(-2).every((d) => d.sms / s.daily >= 0.8),
      )
      return row(v, [
        t.cut.length + ' / ' + n,
        time(t.cut),
        ratio(t.success.length, n),
        String(n - t.success.length),
        time(t.success),
        time(t.matched) + '<small>同批 ' + t.matched.length + ' 轮</small>',
        ratio(retained.length, n),
      ])
    }),
  )
}

function trend(s: Sample) {
  const x = (day: number) => 54 + ((day + 0.5) * 900) / days,
    y = (p: number) => 214 - 184 * p
  const points = versions.map((v) =>
    Array.from({ length: days }, (_, i) => mean(s.trials.map((t) => t[v].days[i].sms / s.daily))),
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
  <svg viewBox="0 0 970 250" role="img" aria-label="各日短信分配比例，虚线为 V2.5.0，实线为 V2.5.1">
    <rect x="${x(drop - 0.5)}" y="26" width="${x(restore) - x(drop)}" height="188" fill="#fff1da"/>
    ${[0, 0.2, 0.5, 0.8, 1].map((p) => `<text x="44" y="${y(p) + 4}" text-anchor="end">${100 * p}%</text><path d="M54 ${y(p)}h900" stroke="#cad9de" stroke-dasharray="${p === 0.2 || p === 0.8 ? '5 3' : '0'}"/>`).join('')}
    ${points[0].map((_, i) => `<text x="${x(i)}" y="238" text-anchor="middle">${i + 1}</text>`).join('')}
    <text x="${x(drop)}" y="16">短信失效</text><text x="${x(restore)}" y="16">渠道恢复</text>
    ${graph}
  </svg></div>`
}
function period(label: string, s: Sample) {
  const recoveryDays = s.trials.flatMap((t) => t.v251.days.slice(restore))
  const pooled = sum(recoveryDays, 'pooled')
  const delta = s.trials.map(
    (t) => ((sum(t.v251.days, 'net') - sum(t.v250.days, 'net')) * 10000) / (days * s.daily),
  )
  const interval = pairedDifferences(delta, 0.95, 1)
  return `<section data-period="${label}"><h3>${label} · ${s.trials.length} 轮</h3>
    ${timings(s)}
    <div class="heading"><h3>每日短信占比</h3><p><b class="old">┄ V2.5.0</b>　<b class="new">━ V2.5.1</b></p></div>
    ${trend(s)}
    <p>渠道恢复后，V2.5.1 有 ${num(pooled)} 次决策使用了跨分群复核证据，占该时段决策的 ${pct(pooled / (s.daily * recoveryDays.length))}。</p>
    <h3>第 1 至 ${days} 天 · 全期</h3>${finance(s)}
    <p>新版净收益更高的轮次为 ${delta.filter((x) => x > 0).length} / ${s.trials.length}。每万人差额 ${signed(mean(delta) / 100, ' 元')}。${interval ? '按轮次配对的 95% t 区间为 ' + signed(interval.low / 100, ' 元') + ' 至 ' + signed(interval.high / 100, ' 元') + '。区间仅反映本批模拟的随机波动，未做多重比较校正。' : ''}</p>
    <h3>第 ${restore + 1} 至 ${days} 天 · 渠道恢复后</h3>${finance(s, restore)}
    <details><summary>逐轮核对恢复耗时与全期收益差</summary>
    ${table(
      '逐轮明细',
      ['随机种子', 'V2.5.0 恢复', 'V2.5.1 恢复', '净收益差（元）'],
      s.trials.map((t) => {
        const cells = versions.map((v) => {
          const r = timing(t[v].days, s.daily)
          return r.cut == null ? '未完成减发' : r.resume == null ? '未恢复' : r.resume + ' 天'
        })
        return `<tr><th scope="row">${t.seed}</th><td>${cells[0]}</td><td>${cells[1]}</td><td>${signed((sum(t.v251.days, 'net') - sum(t.v250.days, 'net')) / 100, '')}</td></tr>`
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
        const r = timing(t[v].days, s.daily)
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

const events = recovery(full)
const old = outcomes(full, 'v250'),
  next = outcomes(full, 'v251')
const common = events.v250.matched.length
const timeChange = common
  ? signed(mean(events.v251.matched) - mean(events.v250.matched), ' 天')
  : '无共同成功轮次'
const periods = [
  ['三批合并', full],
  [scenarios.validation, results.validation],
  [scenarios.restore, results.restore],
  [scenarios.holdout, results.holdout],
] as const
const card = (name: string, value: string, delta: string) =>
  `<article><h3>${name}</h3><strong>${value}</strong><p>${delta}</p></article>`
function totals() {
  const rows = [full, results.stable, results.sustained, results.partial]
  const labels = ['完整恢复', scenarios.stable, scenarios.sustained, scenarios.partial, '全部模拟']
  return table(
    '跨场景收益',
    ['场景', '每版决策量', 'V2.5.0 净收益', 'V2.5.1 净收益', '变化', '变化率'],
    [...rows.map((r) => [r]), rows].map((batch, i) => {
      const net = (v: Version) => batch.reduce((a, s) => a + outcomes(s, v).net, 0)
      const n = batch.reduce((a, s) => a + days * s.daily * s.trials.length, 0)
      const before = net('v250')
      const after = net('v251')
      return `<tr><th scope="row">${labels[i]}</th><td>${num(n)}</td><td>${amount(before)}</td><td>${amount(after)}</td><td>${signed((after - before) / 100, ' 元')}</td><td>${before > 0 ? signed((100 * (after - before)) / before, '%') : '—'}</td></tr>`
    }),
  )
}
const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>V2.5.1 · 渠道恢复放量模拟报告</title>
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
tr.v251>*{background:#e9f7f2}
small{display:block;color:var(--muted);font-size:12px;font-weight:400}
.v251 th,.new,summary{color:var(--teal)}
.v250 th,.old{color:var(--purple)}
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
[data-period],#stable,#failure{break-before:page}
table,small,thead th,.note{font-size:11px}th,td{padding:5px}
svg{width:75%;margin:auto}.scroll{overflow:visible;margin:5px 0 10px}h2,h3{break-after:avoid}
}
</style></head>
<body>
<header><div class="wrap">
<div class="heading"><b>Hermes · 决策实验室</b><div><button id="save">导出 JSON</button> <button id="print">打印 / PDF</button></div></div>
<h1><span>V2.5.1</span> 渠道失效后的恢复放量</h1>
<p>对照 V2.5.0 · ${scenes.length} 组配对模拟 · 每轮 ${days} 天 · 付费率下限 ${pct(floor)}</p>
<nav><a href="#summary">恢复总览</a><a href="#details">每日轨迹</a><a href="#stable">稳定期误报与成本</a><a href="#failure">异常场景</a><a href="#total">整体收益</a></nav>
</div></header>
<main>
<section id="summary"><h2><span>01</span>渠道恢复后的整体表现</h2>
<p>仅合并三个完整恢复批次，共 ${full.trials.length} 轮，每天 ${num(full.daily)} 人。各卡片列出 V2.5.1 的结果和相对 V2.5.0 的变化。下方可以单独查看未参与调整的 ${results.validation.trials.length} 轮独立验证。</p>
<div class="cards">
${card('恢复成功率', pct(events.v251.rate), signed((events.v251.rate - events.v250.rate) * 100, ' 个百分点'))}
${card('双方均恢复的平均耗时', time(events.v251.matched), timeChange + ' · ' + common + ' 轮')}
${card('全期逐日达标率', pct(next.pass / next.periods), signed(100 * (next.pass / next.periods - old.pass / old.periods), ' 个百分点'))}
${card('全期每万人净收益', amount(next.per10k), signed((next.per10k - old.per10k) / 100, ' 元'))}
</div>
<p class="note">第 ${drop + 1} 天短信效果下降，第 ${restore + 1} 天恢复。失效前平均短信占比至少 80%，失效后连续两天降至 20% 及以下，才算成功减发。随后在恢复期连续两天达到 80% 及以上，才算恢复成功。耗时从变化当天算到首个达标日，当天记为 0 天。未恢复轮次留在成功率的分母中，不纳入平均耗时。</p>
</section>
<section id="details"><div class="heading"><h2><span>02</span>减发、恢复与净收益</h2>
<label>选择批次<select id="period">${periods.map(([label]) => '<option>' + label + '</option>').join('')}</select></label></div>
<p>末两日指标以全部轮次为分母，检查第 ${days - 1}、${days} 天是否仍达到恢复标准。逐日达标以轮次日为分母，整段达标按每轮所示时段的累计付费率重算。每万人金额包含不触达用户。</p>
${periods.map(([label, s]) => period(label, s)).join('')}
</section>
<section id="stable"><h2><span>03</span>稳定投放的误触发与探索成本</h2>
<p>渠道效果不变，每天 ${num(results.stable.daily)} 人，共 ${results.stable.trials.length} 轮。</p>
${stable(results.stable)}
</section>
<section id="failure"><h2><span>04</span>恢复信号不成立时的风险</h2>
<p>后段指第 ${restore + 1} 至 ${days} 天。失效人群短信率以实际仍受影响的用户为分母，包含必要的探索样本。全量反弹沿用减发后连续两天回到 80% 的规则。</p>
<h3>短信持续失效</h3>${failures(results.sustained)}
<h3>仅会员恢复 · 约占人群的 45%</h3>${failures(results.partial)}
</section>
<section id="total"><h2><span>05</span>整体净收益</h2>
${totals()}
<p>累计每次分配在 24 小时内的收入，扣除渠道和优惠券成本。完整恢复包含三批，合计按模拟决策量加总，各场景的占比无法代表线上流量。</p>
<p class="note">以上均为合成数据。不同场景单独汇总，每轮两版使用同一批用户，只学习各自实际分配的结果。原批次和复核批次参与了排查与调整，独立验证采用新随机种子。即使模拟中没有误报，实际流量中仍可能发生误判。</p>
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
  link.download='learning-v251.json'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(link.href),1000)
}
</script>
</body></html>`
writeFileSync(path + '.html', html)
