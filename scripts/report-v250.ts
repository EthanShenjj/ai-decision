import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { pairedDifferences } from '../lib/evaluation-stats'

// Offline report only. Importing compare-v250 would inadvertently run the simulator.
const scenarios = {
  stable: ['稳定投放', '渠道效果和用户响应保持稳定，可观察误报与探索成本。'],
  heterogeneous: ['人群差异', '同一会员分群内，触达效果随用户意向变化。'],
  confounded: ['资格混杂', '短信仅对部分用户开放，这批用户自然付费率更高，券成本也更高。'],
  drop: ['短信失效', '短信付费率突降，直到观察结束仍未恢复。'],
  restore: ['失效后恢复', '短信付费率先下降再恢复，单日流量更大。'],
  cold: ['新画布', '各方法都有一天本地随机历史，仅 V2.5.0 可额外使用其他画布的历史。'],
  retention: ['复购差异', '短信与邮件对后续复购有相反影响，短期和长期目标可能冲突。'],
  sparse: ['长期标签缺失', '本地仅有短期反馈，验证缺少成熟标签时的表现。'],
} as const
const names = {
  v250: 'V2.5.0',
  v210: 'V2.1.0',
  segment: '分群最优',
  v209: 'V2.0.9',
  rule: '固定规则',
} as const
const metrics = {
  increment: '增量净收益',
  dayPass: '逐日达标率',
  dailyCV: '日净收益波动',
  ltv: '90 天净收益',
} as const
type Scene = keyof typeof scenarios
type Policy = keyof typeof names
type Metric = keyof typeof metrics
type Baseline = 'v210' | 'segment'
type Field =
  | Metric
  | 'net'
  | 'increment90'
  | 'pay'
  | 'runPass'
  | 'first7'
  | 'last7'
  | 'harmful'
  | 'noAction'
  | 'probeRate'
  | 'probeLoss'
  | 'exposedBefore'
  | 'duringOutage'
  | 'drift'
  | 'restored'
  | 'delayed'
  | 'transfer'
  | 'explanations'
type Observation = Record<Field, number> & { recovery: number | null; resume: number | null }
type Summary = Observation & { recoveryN: number; resumeN: number }
type Pair = { delta: number; low: number; high: number; significant: boolean } | null
type Study = {
  hash: string
  runs: number
  days: number
  drop: number
  restore: number
  warm: number
  regularDaily: number
  recoveryDaily: number
  floor: number
  budget: number
  usage: { cpuCores: number }
  results: Record<
    Scene,
    {
      means: Record<Policy, Summary>
      comparisons: Record<Baseline, Record<Metric, Pair>>
      trials: { seed: number; result: Record<Policy, Observation> }[]
    }
  >
}
const path = 'docs/learning-v250'
const study: Study = JSON.parse(readFileSync(path + '.json', 'utf8'))
const { results, days, runs, floor, drop, restore, regularDaily, recoveryDaily } = study
const scenes = Object.keys(scenarios) as Scene[]
const policies = Object.keys(names) as Policy[]
const primary = Object.keys(metrics) as Metric[]
const references: Baseline[] = ['v210', 'segment']
const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length
const near = (a: number, b: number) => assert.ok(Number.isFinite(a) && Math.abs(a - b) < 1e-7)

// Fail before overwriting a report when a trial or a denominator is missing.
assert.ok(Number.isSafeInteger(runs) && runs > 0 && days > restore && restore > drop && drop > 0)
assert.match(study.hash, /^[a-f\d]{64}$/)
assert.deepEqual(Object.keys(results).sort(), [...scenes].sort())
const seeds = new Set<number>()
for (const scene of scenes) {
  const { means, comparisons, trials } = results[scene]
  assert.equal(trials.length, runs)
  for (const { seed, result } of trials) {
    assert.ok(!seeds.has(seed))
    seeds.add(seed)
    const organic = result.v250.net - result.v250.increment
    const organic90 = result.v250.ltv - result.v250.increment90
    for (const policy of policies) {
      const t = result[policy]
      near(t.net - t.increment, organic)
      near(t.ltv - t.increment90, organic90)
      assert.equal(t.runPass, Number(t.pay >= floor))
      near(t.dayPass * days, Math.round(t.dayPass * days))
    }
  }
  for (const policy of policies) {
    const summary = means[policy]
    for (const key of Object.keys(trials[0].result[policy]) as (keyof Observation)[]) {
      const values = trials.map((t) => t.result[policy][key]).filter((v): v is number => v !== null)
      if (key === 'recovery' || key === 'resume') {
        assert.equal(key === 'recovery' ? summary.recoveryN : summary.resumeN, values.length)
      }
      if (values.length) near(summary[key]!, mean(values))
      else assert.equal(summary[key], null)
    }
  }
  for (const base of references)
    for (const key of primary) {
      const pair = comparisons[base][key]
      if (pair) near(pair.delta, means.v250[key] - means[base][key])
    }
}

const num = (n: number, digits = 0) => {
  assert.ok(Number.isFinite(n))
  return n.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}
const pct = (x: number) => num(100 * x, 2) + '%'
const amount = (key: Metric) => key === 'increment' || key === 'ltv'
const direction = (key: Metric) => (key === 'dailyCV' ? -1 : 1)
const unit = (key: Metric) => (amount(key) ? '元 / 万人' : '百分点')
const sign = (n: number) => (Math.abs(n) < 1e-9 ? '' : n > 0 ? '+' : '−')
function difference(key: Metric, n: number) {
  const v = Math.abs(n) * (amount(key) ? 1 : 100)
  return sign(n) + (v > 1e-9 && v < 0.005 ? '&lt;0.01' : num(v, v >= 100 ? 0 : 2))
}
function tone(key: Metric, delta: number) {
  const d = direction(key) * delta
  return Math.abs(d) < 1e-9 ? 'flat' : d > 0 ? 'gain' : 'loss'
}
const aggregate = (p: Policy, key: Field) => mean(scenes.map((s) => results[s].means[p][key]))
const delta = (s: Scene, b: Baseline, key: Metric) =>
  results[s].means.v250[key] - results[s].means[b][key]
const row = (p: Policy, cells: string[]) =>
  `<tr class="${p === 'v250' ? 'highlight' : ''}"><th scope="row">${names[p]}</th>${cells.map((v) => `<td>${v}</td>`).join('')}</tr>`
function table(headers: string[], rows: string[], label: string, klass = '') {
  return `<div class="scroll" tabindex="0" role="region" aria-label="${label}"><table class="${klass}">
  <thead><tr>${headers.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead>
  <tbody>${rows.join('')}</tbody></table></div>`
}
function summary(key: Metric) {
  const value = aggregate('v250', key)
  const versus = references
    .map((base) => {
      const ref = aggregate(base, key)
      const d = value - ref
      const label = amount(key) && ref > 0 ? ` (${sign(d)}${pct(Math.abs(d) / ref)})` : ''
      return `<div class="versus"><span>较 ${names[base]}</span><b class="${tone(key, d)}">${difference(key, d)}${amount(key) ? ' 元' : ' 个百分点'}${label}</b></div>`
    })
    .join('')
  return `<article><h3>${metrics[key]} ${direction(key) > 0 ? '↑' : '↓'}</h3>
  <strong class="figure">${amount(key) ? num(value) + '<small> 元 / 万人</small>' : pct(value)}</strong>${versus}</article>`
}
function kpiTable(scene?: Scene) {
  return table(
    [
      '策略',
      '净收益',
      '增量净收益',
      '付费率',
      '逐日达标',
      '全期达标',
      '日波动 CV',
      '90 天净收益',
      '90 天增量',
    ],
    policies.map((p) => {
      const v = (k: Field) => (scene ? results[scene].means[p][k] : aggregate(p, k))
      return row(p, [
        num(v('net')),
        num(v('increment')),
        pct(v('pay')),
        pct(v('dayPass')),
        pct(v('runPass')),
        pct(v('dailyCV')),
        num(v('ltv')),
        num(v('increment90')),
      ])
    }),
    (scene ? scenarios[scene][0] : '等权平均') + '各策略表现',
  )
}

// Pair at the replicate level, never at the decision/day level. Each
// replicate has one independent seed per scene, weighted equally.
function aggregateIntervals() {
  const rows = references.map((baseline) => {
    const cells = primary.map((key) => {
      const observations = Array.from({ length: runs }, (_, index) =>
        mean(
          scenes.map((scene) => {
            const { result } = results[scene].trials[index]
            return result.v250[key] - result[baseline][key]
          }),
        ),
      )
      const pair = pairedDifferences(observations, 0.95, primary.length * references.length)
      if (!pair) return '<td>差值无变异，无法估计区间</td>'
      near(pair.delta, aggregate('v250', key) - aggregate(baseline, key))
      return `<td>[${difference(key, pair.low)}, ${difference(key, pair.high)}]</td>`
    })
    return `<tr><th scope="row">较 ${names[baseline]}</th>${cells.join('')}</tr>`
  })
  return table(
    ['等权平均差值', ...primary.map((k) => metrics[k] + ' · ' + unit(k))],
    rows,
    '总体配对差值区间',
  )
}

function comparison(base: Baseline) {
  const headers = primary.map((k) => {
    const changes = scenes.map((s) => tone(k, delta(s, base, k)))
    const count = (kind: string) => changes.filter((t) => t === kind).length
    return `${metrics[k]} ${direction(k) > 0 ? '↑' : '↓'}<small>${unit(k)} · ${count('gain')} 好转 / ${count('loss')} 退步</small>`
  })
  const rows = scenes.map((scene) => {
    const cells = primary
      .map((k) => {
        const d = delta(scene, base, k)
        const max = Math.max(1e-8, ...scenes.map((s) => Math.abs(delta(s, base, k))))
        const width = ((50 * Math.abs(d)) / max).toFixed(3)
        const pair = results[scene].comparisons[base][k]
        const range = pair ? `[${difference(k, pair.low)}, ${difference(k, pair.high)}]` : '无法估计区间'
        return `<td><b class="${tone(k, d)}">${difference(k, d)}${pair?.significant ? ' *' : ''}</b>
        <div class="scale ${tone(k, d)}" aria-hidden="true"><i style="${d >= 0 ? 'left' : 'right'}:50%;width:${width}%"></i></div>
        <small>${range}</small></td>`
      })
      .join('')
    return `<tr><th scope="row"><a href="#details" data-scene="${scene}">${scenarios[scene][0]} ↘</a></th>${cells}</tr>`
  })
  return `<section data-base="${base}"><h3 class="print-title">V2.5.0 减去 ${names[base]}</h3>${table(['场景', ...headers], rows, 'V2.5.0 减去 ' + names[base], 'matrix')}</section>`
}
function details(scene: Scene) {
  const { means } = results[scene]
  const n = scene === 'restore' ? recoveryDaily : regularDaily
  const actions = table(
    [
      '策略',
      '首周净收益',
      '末周净收益',
      '失效期短信占比',
      '不触达占比',
      '负增量触达',
      '探索占比',
      '探索损失率',
    ],
    policies.map((p) => {
      const t = means[p]
      const probe = p !== 'rule' && p !== 'segment'
      return row(p, [
        num(t.first7),
        num(t.last7),
        scene === 'drop' || scene === 'restore' ? pct(t.duringOutage) : '—',
        pct(t.noAction),
        pct(t.harmful),
        probe ? pct(t.probeRate) : '—',
        probe ? pct(t.probeLoss) : '—',
      ])
    }),
    '路径分配和学习表现',
  )
  const v = means.v250
  const use = [
    ['解释覆盖', v.explanations],
    ['使用长期价值', v.delayed],
    ['采用迁移历史', v.transfer],
    ['识别衰减', v.drift],
    ['识别恢复', v.restored],
  ] as const
  return `<section data-detail="${scene}">
  <div class="detail-heading"><h3>${scenarios[scene][0]}</h3><span>${num(n)} 人 / 天 · 每策略每轮 ${num(n * days)} 人</span></div>
  <p>${scenarios[scene][1]}</p>
  ${kpiTable(scene)}${actions}
  <div class="uses"><b>V2.5.0 决策记录</b>${use.map(([label, value]) => `<span>${label} <strong>${pct(value)}</strong></span>`).join('')}</div>
  </section>`
}
function recovery(scene: 'drop' | 'restore') {
  const { means } = results[scene]
  const back = scene === 'restore'
  const event = (time: number | null, n: number) =>
    `${n} / ${runs}<small>${time == null ? '未观察到' : '平均 ' + num(time, 2) + ' 天'}</small>`
  return `<section class="half"><h3>${scenarios[scene][0]}</h3><p>第 ${drop + 1} 天失效${back ? '，第 ' + (restore + 1) + ' 天恢复' : '，持续至第 ' + days + ' 天'}</p>
  ${table(
    ['策略', '失效前', '失效期', '降至 ≤20%', ...(back ? ['减发后回到 ≥80%'] : [])],
    policies.map((p) => {
      const t = means[p]
      const throttled = results[scene].trials.flatMap(({ result }) => {
        const trial = result[p]
        return trial.exposedBefore >= 0.8 && trial.recovery != null ? [trial] : []
      })
      const resumed = throttled.flatMap((trial) => (trial.resume == null ? [] : [trial.resume]))
      return row(p, [
        pct(t.exposedBefore),
        pct(t.duringOutage),
        event(throttled.length ? mean(throttled.map((t) => t.recovery!)) : null, throttled.length),
        ...(back ? [event(resumed.length ? mean(resumed) : null, resumed.length)] : []),
      ])
    }),
    '短信分配占比和调整速度',
  )}
  </section>`
}

const html = `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>V2.5.0 联合决策 · 模拟验证报告</title>
<style>
:root{--navy:#153244;--ink:#172f40;--light:#e0e7e7;--quiet:#526875;--gain:#087467;--loss:#b13f28;--teal:#91eed6;--paper:#f4f7f6}
*{box-sizing:border-box}
body{margin:0;color:var(--ink);background:var(--paper);font:14px/1.7 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
h1,h2,h3,p{margin:0}
h1,h2,h3{line-height:1.35}
h1{font-size:clamp(24px,3.5vw,42px);letter-spacing:-.035em}
h2{font-size:22px}
h3{font-size:17px}
p{color:var(--quiet)}
a{color:inherit;text-decoration:none}
a:hover{text-decoration:underline;text-underline-offset:4px}
button,select{font:inherit;cursor:pointer;color:inherit;padding:7px 13px;border:1px solid #bdced0;background:white;border-radius:7px}
button:hover,select:hover{border-color:var(--gain)}
button:focus-visible,select:focus-visible,a:focus-visible,.scroll:focus-visible{outline:3px solid #d29b1d;outline-offset:3px}
header{background:var(--navy);color:white}
.wrap{width:min(1240px,94%);margin:auto}
.top,.bar,.versus,.detail-heading,.actions,.uses,nav{display:flex;align-items:center;flex-wrap:wrap;gap:12px}
.top,.bar,.versus,.detail-heading{justify-content:space-between}
.top{padding:18px 0;border-bottom:1px solid #ffffff2e}
.brand{font-size:14px;font-weight:700;letter-spacing:.08em}
.brand:before{content:"";display:inline-block;width:8px;height:8px;background:var(--teal);margin-right:10px;transform:rotate(45deg)}
header button{background:transparent;border-color:#66828f;font-size:13px;padding:5px 12px}
header button:hover{border-color:var(--teal)}
.hero{padding:34px 0 28px}
.hero p{margin-top:12px;color:#d0dfeb;font-size:15px}
.hero em{font-style:normal;color:var(--teal)}
nav{border-top:1px solid #ffffff2e;gap:10px 28px;padding:13px 0;color:#daedf2;font-size:13px}
main{padding:26px 0 45px}
main>section{scroll-margin-top:15px;margin-bottom:22px;padding:26px;background:white;border:1px solid var(--light);border-radius:16px}
.bar{margin-bottom:14px}
.bar h2 span{font-size:14px;font-weight:650;color:var(--gain);margin-right:12px;letter-spacing:.04em}
.bar p{margin-top:6px}
.kpis{display:grid;gap:12px;grid-template-columns:repeat(4,minmax(0,1fr));margin:18px 0}
article{padding:15px 17px;border:1px solid var(--light);border-radius:10px;background:#fafcfc}
article h3{font-size:14px;color:var(--quiet)}
.figure{display:block;font-size:clamp(25px,2.5vw,34px);letter-spacing:-.035em;margin:4px 0 8px}
small{font-weight:400;font-size:12px;color:var(--quiet);letter-spacing:0}
.versus{font-size:12px;color:var(--quiet);gap:3px 6px;margin-top:4px}
.versus b{font-weight:600}
.flat{color:var(--quiet)}
.gain{color:var(--gain)}
.loss{color:var(--loss)}
.scroll{overflow:auto;border-radius:9px;border:1px solid var(--light);margin:14px 0}
table{width:100%;border-collapse:separate;border-spacing:0;font-size:13px;white-space:nowrap;text-align:right}
td,th{padding:12px;border-bottom:1px solid var(--light)}
thead th{font-weight:600;font-size:12px;color:var(--quiet);background:#edf2f3}
th:first-child{text-align:left;position:sticky;left:0;z-index:1}
tbody th{background:white}
tbody tr:last-child > *{border-bottom:0}
tr.highlight > *{background:#e6f5f0;font-weight:650;color:#0c5c53}
tr:hover > *{background:#f0f6fa}
table small{display:block}
.note{font-size:13px;color:var(--quiet);line-height:1.85}
.axis{display:flex;align-items:center;gap:16px;flex-wrap:wrap;margin:14px 0;font-size:13px}
.axis b:before{content:"";display:inline-block;width:8px;height:8px;background:currentColor;border-radius:2px;margin-right:6px}
.actions{gap:6px}
.actions [aria-pressed=true]{background:var(--navy);color:white;border-color:var(--navy)}
.matrix{table-layout:fixed;min-width:850px;text-align:center}
.matrix th:first-child{width:140px}
.matrix th{font-size:14px}
.matrix td{padding:9px}
.matrix b{font-size:15px}
.matrix a{color:var(--navy)}
.scale{position:relative;width:84%;height:6px;border-radius:4px;background:#ecf0f2;margin:6px auto;overflow:visible}
.scale:after{position:absolute;content:"";width:1px;left:50%;height:12px;top:-3px;background:#82959d}
.scale i{display:block;background:currentColor;position:absolute;height:100%;border-radius:3px}
.detail-heading{margin-top:20px;padding-top:18px;border-top:1px solid var(--light)}
.detail-heading span{color:var(--quiet);font-size:13px}
[data-detail]>p,.half p{margin-top:6px}
.uses{font-size:13px;background:#f3f7f8;padding:13px 16px;border-radius:8px;gap:8px 24px;margin:15px 0}
.uses span{color:var(--quiet)}
.uses strong{color:var(--ink)}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-top:20px}
.half{min-width:0}
.half td,.half th{padding:10px}
.method{display:grid;grid-template-columns:1fr 1fr;gap:22px 36px}
.method h3{font-size:15px;margin-bottom:4px}
.audit{border-top:1px solid var(--light);padding-top:16px;margin-top:22px;overflow-wrap:anywhere}
.print-title{display:none}
@media(max-width:1080px){.kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.pair{grid-template-columns:1fr}}
@media(max-width:680px){
  .hero{padding:24px 0}.hero p{font-size:14px}.top{padding:12px 0}nav{gap:8px 14px}
  h2{font-size:19px}main>section{padding:17px 14px}.method{grid-template-columns:1fr}
  .kpis{gap:8px}article{padding:10px}article h3{font-size:13px}.figure{font-size:23px}.figure small{display:block;font-size:11px}
  .versus{flex-direction:column;align-items:flex-start;gap:0;font-size:11px;margin-top:7px}
  td,th{padding:9px}.matrix th:first-child{width:108px}.scroll{margin:11px 0}
}
@media print{
  @page{size:A4 landscape;margin:11mm}
  body,header{color:#102d40;background:white}body{font-size:11px;print-color-adjust:exact}
  .wrap{width:100%}.hero{padding:3px 0}.hero p,.hero em{color:var(--ink);font-size:12px}
  h1{font-size:25px}h2{font-size:18px}h3{font-size:15px}
  .top,nav,.actions,select,.selector{display:none}
  main{padding:0}main>section{border:0;padding:11px 0;margin:0}
  .kpis{grid-template-columns:repeat(4,1fr)}.pair{grid-template-columns:1fr 1fr}
  .scroll{overflow:visible}.matrix{min-width:0}.matrix th:first-child{width:100px}
  .matrix td,td,th,.half td,.half th{padding:5px}.matrix th,.matrix b,table,thead th,table small,.note,.uses,.versus{font-size:11px}
  .print-title,[data-base][hidden],[data-detail][hidden]{display:block!important}
  [data-base],[data-detail],#arms,#method{break-inside:avoid}
  #comparison,#details,#arms{break-before:page}
  .bar,.print-title{break-after:avoid}
}
</style></head>
<body>
<header><div class="wrap">
  <div class="top"><div class="brand">Hermes · 决策实验室</div><div class="actions"><button id="save">导出数据</button><button id="pdf">打印 / PDF</button></div></div>
  <div class="hero"><h1><em>V2.5.0</em> 联合决策模拟验证</h1>
    <p>${scenes.length} 个场景 · 每场景 ${runs} 轮配对模拟 · 每轮 ${days} 天 · ${policies.length} 种策略 · 付费率下限 ${pct(floor)}</p>
  </div>
  <nav><a href="#overview">总体表现</a><a href="#comparison">场景差异</a><a href="#details">策略明细</a><a href="#arms">失效与恢复</a><a href="#method">实验口径</a></nav>
</div></header>
<main class="wrap">
  <section id="overview">
    <div class="bar"><div><h2><span>01</span>V2.5.0 等权平均表现</h2>
    <p>先取各场景的轮次均值，再对 ${scenes.length} 个场景等权平均。金额为每万人净收益，含主动不触达用户。</p></div></div>
    <div class="kpis">${primary.map(summary).join('')}</div>
    ${kpiTable()}
    <p class="note">逐日达标率按达到付费率下限的天数计算，共 ${num(days * runs * scenes.length)} 个场景日。全期达标率按整轮累计付费率计算，共 ${num(runs * scenes.length)} 轮。日波动 CV 为每轮每日人均净收益的标准差除以均值，越低表示波动越小。金额卡片括号内为相对基线均值的变化。</p>
    <details><summary>总体差值的 95% 同时置信区间</summary>
      ${aggregateIntervals()}
      <p class="note">同一轮序号下先算各场景配对差，再等权平均。用 ${runs} 个独立轮次均值计算配对 t 区间，总体 ${primary.length * references.length} 项比较单独做 Bonferroni 校正。区间只描述这些固定场景中的模拟波动，跨过 0 时无法确认差异方向。</p>
    </details>
  </section>
  <section id="comparison">
    <div class="bar"><div><h2><span>02</span>各场景与基线的差值</h2><p>每列按本列最大绝对差值缩放。点击场景名称查看全部策略。</p></div>
      <div class="actions" role="group" aria-label="选择对照基线">${references.map((b) => `<button data-for="${b}">对比 ${names[b]}</button>`).join('')}</div>
    </div>
    <div class="axis"><b class="gain">好转</b><b class="loss">退步</b><b class="flat">持平</b><span>左侧为负差，右侧为正差。仅波动指标下降代表改善。</span></div>
    ${references.map(comparison).join('')}
    <p class="note">每格显示 V2.5.0 减去所选基线的均值和配对差值区间。按 ${scenes.length * references.length * primary.length} 项场景比较做 Bonferroni 校正，整体置信水平 95%。星号表示差值通过校正后的双侧检验。好转和退步按均值方向计数，数值误差范围内视为持平。配对差值完全一致或轮数不足时无法估计区间。</p>
  </section>
  <section id="details">
    <div class="bar"><div><h2><span>03</span>场景内的策略表现</h2><p>金额统一为元 / 万人。首周和末周按各自 7 天分配人数归一化。</p></div>
      <label class="selector">选择场景 <select id="select">${scenes.map((s) => `<option value="${s}">${scenarios[s][0]}</option>`).join('')}</select></label>
    </div>
    ${scenes.map(details).join('')}
    <p class="note">负增量触达为所选动作的真实期望净收益低于不触达的决策占比，仅模拟可知。探索损失率为探索动作相对常规分配的预期机会损失之和除以实际短期净收益，仅累计正损失。决策记录按涉及相应信号的决策次数统计，同一状态可持续多次，不能解释为独立告警次数。</p>
  </section>
  <section id="arms">
    <div class="bar"><div><h2><span>04</span>短信失效与恢复</h2><p>失效前和失效期两列为短信占全部决策的比例。阈值列显示达到条件的轮数及这些轮次的平均耗时。</p></div></div>
    <div class="pair">${recovery('drop')}${recovery('restore')}</div>
    <p class="note">失效前短信平均占比至少为 80%，失效后连续两天降到 20% 及以下，才计为减发成功。在同一轮先成功减发、再连续两天恢复到 80% 及以上才计为恢复。耗时从变化当天至首个达标日计算，未达标轮次保留在分母，均值仅统计成功轮次。原始数据中的 recovery 与 resume 分别记录单个阈值的命中时间。</p>
  </section>
  <section id="method">
    <div class="bar"><h2><span>05</span>实验口径与限制</h2></div>
    <div class="method">
      <div><h3>模拟人群与反馈</h3><p>同一轮策略共享用户、资格和潜在结果。每人仅分配一次，短信、邮件、不触达三选一。每种策略仅学习自身所选动作的反馈，次日更新。普通场景每日 ${num(regularDaily)} 人，恢复场景每日 ${num(recoveryDaily)} 人。</p></div>
      <div><h3>短期与长期收益</h3><p>短期取 24 小时内付费金额扣除渠道费用和补贴，增量以同一批用户全部不触达为参照。90 天净收益另计一次模拟后续复购的净贡献。试验期内的新用户未来收益仅用于评估，长期学习依赖已有成熟历史。</p></div>
      <div><h3>对照策略</h3><p>分群最优按会员身份和已观察的历史净收益均值逐日选择合格路径。固定规则给会员或无短信资格的人发邮件，其余发短信。V2.0.9 使用全局模型，V2.1.0 以分群估计增量，V2.5.0 另有意向特征和长期价值信号。</p></div>
      <div><h3>结果适用范围</h3><p>通常以 ${num(study.warm)} 条随机历史预热。新画布只共享一天本地随机历史，V2.5.0 另有 ${num(study.warm)} 条独立来源样本。各版本的数据与策略同时变化，无法将总体差异归因于单一功能。模拟人群和复购机制均为预设，线上表现仍需真实对照实验验证。</p></div>
    </div>
    <p class="audit note">串行模拟 · 单逻辑核预算 ${pct(study.budget)} · 本次记录进程的平均 CPU 用量相当于单个逻辑核的 ${pct(study.usage.cpuCores)}。<br>实验指纹 <code>${study.hash}</code></p>
  </section>
</main>
<script id="study" type="application/json">${JSON.stringify(study).replaceAll('<', '\\u003c')}</script>
<script>
const all = s => document.querySelectorAll(s)
function chooseBase(base){
  all('[data-base]').forEach(el => el.hidden = el.dataset.base !== base)
  all('[data-for]').forEach(el => el.setAttribute('aria-pressed', String(el.dataset.for === base)))
}
all('[data-for]').forEach(el => el.onclick = () => chooseBase(el.dataset.for))
chooseBase('v210')
const selector = document.getElementById('select')
function chooseScene(scene){
  selector.value = scene
  all('[data-detail]').forEach(el => el.hidden = el.dataset.detail !== scene)
}
selector.onchange = () => chooseScene(selector.value)
all('[data-scene]').forEach(el => el.onclick = () => chooseScene(el.dataset.scene))
chooseScene(selector.value)
document.getElementById('pdf').onclick = () => window.print()
document.getElementById('save').onclick = () => {
  const data = document.getElementById('study').textContent
  const file = URL.createObjectURL(new Blob([data],{type:'application/json'}))
  const a = document.createElement('a')
  a.href = file
  a.download = 'learning-v250.json'
  a.click()
  setTimeout(()=>URL.revokeObjectURL(file),1000)
}
</script>
</body></html>`

writeFileSync(path + '.html', html)
