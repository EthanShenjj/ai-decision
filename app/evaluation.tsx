'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, Play, Plus, ArrowLeftRight } from 'lucide-react'
import archive from '@/docs/coffeebar-evaluation.json'
import validation from '@/docs/coffeebar-adaptive-validation.json'
import { individualStudies } from '@/lib/individual-archive'
import { autoArchive } from '@/lib/auto-archive'
import { autoConfig } from '@/lib/auto-study'
import { Stability } from './evaluation-stability'
import { Learning } from './evaluation-learning'
import { Continual } from './evaluation-continual'
import { Rapid } from './evaluation-rapid'
import { Memory } from './evaluation-memory'
import { Guard } from './evaluation-guard'
import { Resilience } from './evaluation-resilience'
import resilienceArchive from '@/docs/coffeebar-resilience-summary.json'
import swiftArchive from '@/docs/coffeebar-swift-summary.json'
import { swiftRows, type SwiftReport } from '@/lib/swift-report'
import { resilienceRows, type ResilienceReport } from '@/lib/resilience-report'
import guardArchive from '@/docs/coffeebar-guard-summary.json'
import { guardRows, type GuardReport } from '@/lib/guard-report'
import memoryArchive from '@/docs/coffeebar-memory-summary.json'
import { memoryRows, type MemoryReport } from '@/lib/memory-report'
import rapidArchive from '@/docs/coffeebar-rapid-summary.json'
import { rapidRows, type RapidReport } from '@/lib/rapid-report'
import continualArchive from '@/docs/coffeebar-continual-summary.json'
import { continualRows, type ContinualReport } from '@/lib/continual-report'
import learningArchive from '@/docs/coffeebar-learning-summary.json'
import { learningRows, type LearningReport } from '@/lib/learning-report'
import {
  coffeeNames,
  scenarioNames,
  validSeed,
  type CoffeeConfig,
  type EvaluationRun,
} from '@/lib/evaluation'
import {
  analyze,
  comparisonCount,
  evaluationRows,
  samplePlan,
  type Analysis,
} from '@/lib/evaluation-report'
import { count, csv, download, Modal, Tabs } from './ui'
import { Diagnosis, ExperimentInfo, Trial } from './evaluation-report'
import EvaluationImport from './evaluation-import'
import './evaluation.css'
import Objective from './evaluation-objective'
import Decisions, { LongValue } from './evaluation-value'
import Observed, { type ObservationContext } from './evaluation-observed'

const optimized = validation as EvaluationRun
const learning = learningArchive as LearningReport
const continual = continualArchive as ContinualReport
const rapid = rapidArchive as RapidReport
const memory = memoryArchive as MemoryReport
const guard = guardArchive as GuardReport
const previousResilience = resilienceArchive as ResilienceReport
const swift = swiftArchive as SwiftReport
const presets = new Map<EvaluationRun, string>([
  ...autoArchive,
  ...individualStudies,
  [optimized, '优化验证'],
  [archive as EvaluationRun, '原始对照'],
])

function NewExperiment({
  start,
  close,
  initial,
}: {
  start: (result: EvaluationRun) => void
  close: () => void
  initial: CoffeeConfig
}) {
  const [scenario, pick] = useState(initial.scenario)
  const [ids, choose] = useState(initial.ids)
  const [rounds, setRounds] = useState(String(initial.rounds))
  const [seed, setSeed] = useState(String(initial.seed))
  const [completed, setProgress] = useState<number>()
  const [error, setError] = useState('')
  const worker = useRef<Worker | null>(null)
  function stop() {
    worker.current?.terminate()
    worker.current = null
  }
  useEffect(() => stop, [])
  const busy = completed !== undefined
  const valid =
    /^\d+$/.test(seed) &&
    validSeed(+seed) &&
    Number.isInteger(+rounds) &&
    +rounds >= 1 &&
    +rounds <= 100 &&
    ids.length >= 2 &&
    ids.length <= 6
  function launch() {
    if (!valid || busy) return
    setError('')
    setProgress(0)
    function fail(message: string) {
      stop()
      setProgress(undefined)
      setError(message)
    }
    try {
      const w = new Worker(new URL('./evaluation.worker.ts', import.meta.url), { type: 'module' })
      worker.current = w
      w.onerror = () => fail('模拟任务启动失败，请刷新页面再试。')
      w.onmessage = ({ data }) => {
        if (data.error) fail(data.error)
        else if (data.result) {
          stop()
          start(data.result)
        } else setProgress(data.completed)
      }
      w.postMessage({ ids, seed: +seed, rounds: +rounds, scenario } satisfies CoffeeConfig)
    } catch {
      fail('当前浏览器无法启动本地模拟任务。')
    }
  }
  const order = Object.keys(coffeeNames) as CoffeeConfig['ids']
  return (
    <Modal title="新建 CoffeeBar 模拟实验" close={close}>
      <p>
        每轮单独生成 8 万名训练会员和 2 万名评估会员。仅在本机逐轮计算，轮间暂停以降低 CPU
        占用。不会读取项目订单或发送消息。
      </p>
      <fieldset disabled={busy} className="ev-setup stack">
        <label>
          模拟场景
          <select
            aria-label="模拟场景"
            value={scenario}
            onChange={(e) => pick(e.target.value as CoffeeConfig['scenario'])}
          >
            {Object.entries(scenarioNames).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <small>
          菜单浏览、优惠券点击和内容互动对各渠道的影响可设为明显、弱或无。「混合差异」让不同阶段同时具有三种响应强度。自动
          AI 仅根据训练记录判断哪些阶段适合个体化。
        </small>
        <div className="ev-fields">
          <label>
            独立轮数（1 至 100）
            <input
              type="number"
              min={1}
              max={100}
              value={rounds}
              onChange={(e) => setRounds(e.target.value)}
            />
          </label>
          <label>
            随机种子
            <input
              type="number"
              min={0}
              max={4294967295}
              value={seed}
              onChange={(e) => setSeed(e.target.value)}
            />
          </label>
        </div>
        <div>
          <h3>参与策略（选 2 至 6 项）</h3>
          <div className="ev-fields ev-checks">
            {order.map((id) => (
              <label className="row" key={id}>
                <input
                  type="checkbox"
                  disabled={ids.length === 6 && !ids.includes(id)}
                  checked={ids.includes(id)}
                  onChange={() => choose(ids.includes(id) ? ids.filter((k) => k !== id) : [...ids, id])}
                />
                {coffeeNames[id]}
              </label>
            ))}
          </div>
        </div>
      </fieldset>
      {busy ? (
        <div role="status">
          <progress value={completed} max={+rounds} /> 已完成 {completed} / {rounds} 轮
        </div>
      ) : (
        <small>
          {valid
            ? count(+rounds * 20000) +
              ' 人随机分入 ' +
              ids.length +
              ' 组，每组约 ' +
              count(Math.round((+rounds * 20000) / ids.length)) +
              ' 人。'
            : '请选择 2 至 6 个策略，轮数为 1 至 100，种子为 0 至 4294967295 的整数。'}
        </small>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="row">
        <button className="primary" disabled={busy || !valid} onClick={launch}>
          <Play />
          开始模拟
        </button>
        <button onClick={close}>{busy ? '取消模拟' : '取消'}</button>
      </div>
    </Modal>
  )
}

function SamplePlanner({ report, groups }: { report: Analysis; groups: number }) {
  const [power, setPower] = useState(0.8)
  const [mde, setMde] = useState('0.20')
  const [sd, setSd] = useState('')
  const [k, setK] = useState(groups)
  const { main, a, confidence } = report
  const sigma = sd ? Number(sd) * 100 : report.sd || 0
  const plan = samplePlan(sigma, Number(mde) * 100, confidence, power, k)
  const reached = Math.min(main.b.n, a.n)
  return (
    <section className="ev-planner">
      <h2>每组需要多少人</h2>
      <p>
        输入希望识别的最小人均净收益差和历史波动，估算下一次等量随机实验需要的样本。默认使用参照组的样本标准差。
      </p>
      <div className="ev-inputs">
        <label>
          最小可检测差异（元）
          <input
            type="number"
            value={mde}
            step="0.01"
            min="0.01"
            onChange={(e) => setMde(e.target.value)}
          />
        </label>
        <label>
          人均净收益标准差（元）
          <input
            type="number"
            value={sd}
            min="0.01"
            step="0.01"
            placeholder={report.sd ? '自动 · ' + (report.sd / 100).toFixed(3) : '请填写历史标准差'}
            onChange={(e) => setSd(e.target.value)}
          />
        </label>
        <label>
          统计功效
          <select aria-label="统计功效" value={power} onChange={(e) => setPower(+e.target.value)}>
            {[0.8, 0.9, 0.95].map((v) => (
              <option value={v} key={v}>
                {v * 100}%
              </option>
            ))}
          </select>
        </label>
        <label>
          实验组数
          <select aria-label="实验组数" value={k} onChange={(e) => setK(+e.target.value)}>
            {[2, 3, 4, 5, 6].map((v) => (
              <option value={v} key={v}>
                {v} 组
              </option>
            ))}
          </select>
        </label>
      </div>
      {plan ? (
        <div className="ev-plan" role="status">
          <div>
            <small>建议每组至少</small>
            <strong>{count(plan.perArm)} 人</strong>
          </div>
          <div>
            <small>{k} 组合计</small>
            <strong>{count(plan.total)} 人</strong>
          </div>
          {k === groups && (
            <div>
              <small>本次评估组与参照组中较小的一组</small>
              <b>
                {count(reached)} 人 ·{' '}
                {reached >= plan.perArm
                  ? '达到规划量'
                  : '距规划量还差 ' + count(plan.perArm - reached) + ' 人'}
              </b>
              <progress
                max={plan.perArm}
                value={Math.min(reached, plan.perArm)}
                aria-label="样本量进度"
              />
            </div>
          )}
        </div>
      ) : (
        <p role="alert">请填写有效的正数并检查样本量是否超出计算范围。</p>
      )}
      <small>
        按 {confidence * 100}% 置信度、{comparisonCount(k)}{' '}
        对比较校正，使用两独立样本正态近似，假设各组方差相近。规划量用于实验前估算。达到规划量也可能没有显著差异。
      </small>
    </section>
  )
}

export default function EvaluationCenter({
  history,
  observed,
  save,
}: {
  observed?: ObservationContext
  history: EvaluationRun[]
  save: (r: EvaluationRun) => void
}) {
  const [index, select] = useState(0)
  const [tab, updateTab] = useState(
    !history.length
      ? '持续学习'
      : history[0].simulation?.individual || history[0].simulation?.auto
        ? '跨轮稳定性'
        : '随机对照',
  )
  const [jump, setJump] = useState<{ stage: string }>()
  const [example, setExample] = useState(false)
  const [visited, visit] = useState(false)
  const comparing = tab === '决策差异'
  const tracking = tab === '长期价值'
  const optimizing = tab === '目标优化'
  const special = comparing || tracking || optimizing
  function setTab(next: string) {
    updateTab(next)
    if (next === '长期价值') visit(true)
    const hash =
      next === '目标优化'
        ? '#evaluation-objective'
        : next === '决策差异'
          ? '#evaluation-differences'
          : next === '长期价值'
            ? '#evaluation-lifetime'
            : '#evaluation'
    if (hash !== location.hash) window.history.replaceState(window.history.state, '', hash)
  }
  useEffect(() => {
    const route = () => {
      if (location.hash === '#evaluation-objective') updateTab('目标优化')
      else if (location.hash === '#evaluation-differences') updateTab('决策差异')
      else if (location.hash === '#evaluation-lifetime') {
        updateTab('长期价值')
        visit(true)
      } else if (location.hash === '#evaluation')
        updateTab((prev) => (['决策差异', '长期价值', '目标优化'].includes(prev) ? '持续学习' : prev))
    }
    route()
    window.addEventListener('hashchange', route)
    return () => window.removeEventListener('hashchange', route)
  }, [])
  const [scenario, pick] = useState(swift.cases.findIndex((s) => s.id === 'rebound'))
  const [version, setVersion] = useState('swift')
  const resilient = version === 'resilience' || version === 'swift'
  const resilience = version === 'swift' ? swift : previousResilience
  const protectedActions = version === 'guard'
  const remembered = version === 'memory'
  const dynamic = version === 'continual'
  const fast = version === 'rapid'
  const longitudinal = tab === '持续学习'
  const [show, create] = useState(false)
  const [primary, setPrimary] = useState(0)
  const [reference, setReference] = useState(1)
  const [confidence, setConfidence] = useState(0.95)
  const experiments = [...history, ...presets.keys()]
  const run = experiments[index]
  const report = useMemo(
    () => analyze(run, primary, reference, confidence),
    [run, primary, reference, confidence],
  )
  const tabs = run.simulation
    ? [
        '持续学习',
        '决策差异',
        '长期价值',
        '目标优化',
        '随机对照',
        '跨轮稳定性',
        '模拟诊断',
        '样本量规划',
        '自有实验',
      ]
    : ['持续学习', '决策差异', '长期价值', '目标优化', '随机对照', '样本量规划', '自有实验']
  function open(i: number, selected = experiments[i]) {
    select(i)
    setPrimary(0)
    setReference(1)
    setConfidence(0.95)
    setTab(
      selected === optimized || selected.simulation?.individual || selected.simulation?.auto
        ? '跨轮稳定性'
        : '随机对照',
    )
  }
  function done(result: EvaluationRun) {
    save(result)
    open(0, result)
    create(false)
    window.scrollTo(0, 0)
  }
  function swap() {
    setPrimary(reference)
    setReference(primary)
  }
  const options = run.arms.map((a, i) => (
    <option key={a.id} value={i}>
      {a.name}
    </option>
  ))
  const importing = tab === '自有实验'
  return (
    <div className="ev-center">
      <div className="between heading">
        <h1>效果评估中心</h1>
        <div className="row">
          {!importing && !special && (
            <button
              className="route-link"
              onClick={() =>
                longitudinal
                  ? resilient
                    ? version === 'swift'
                      ? download('CoffeeBar-快速恢复与止损复核', csv(swiftRows(swift)))
                      : download('CoffeeBar-持续止损与渐进恢复', csv(resilienceRows(resilience)))
                    : protectedActions
                      ? download('CoffeeBar-动作衰减监测与止损', csv(guardRows(guard)))
                      : remembered
                        ? download('CoffeeBar-策略记忆与自动择优', csv(memoryRows(memory)))
                        : fast
                          ? download('CoffeeBar-快速恢复', csv(rapidRows(rapid)))
                          : dynamic
                            ? download('CoffeeBar-动态回退', csv(continualRows(continual)))
                            : download('CoffeeBar-持续学习', csv(learningRows(learning)))
                  : download('实验评估-' + run.seed, csv(evaluationRows(run, report)))
              }
            >
              <Download />
              导出结果
            </button>
          )}
          {!special && (
            <button className="primary" onClick={() => create(true)}>
              <Plus />
              {longitudinal ? '新建独立轮次实验' : '新建模拟实验'}
            </button>
          )}
        </div>
      </div>
      <div className="between ev-top">
        <Tabs names={tabs} index={tabs.indexOf(tab)} set={(n) => setTab(tabs[n])} />
        {longitudinal ? (
          <div className="row">
            <select
              aria-label="学习版本"
              value={version}
              onChange={(e) => {
                if (scenario >= guard.cases.length && e.target.value === 'guard')
                  pick(guard.cases.findIndex((s) => s.id === 'shock'))
                else if (scenario >= memory.cases.length && ['memory', 'rapid'].includes(e.target.value))
                  pick(memory.cases.findIndex((s) => s.id === 'return'))
                else if (
                  scenario >= continual.cases.length &&
                  !['swift', 'resilience', 'guard', 'memory', 'rapid'].includes(e.target.value)
                )
                  pick(continual.cases.findIndex((s) => s.id === 'fade'))
                setVersion(e.target.value)
              }}
            >
              <option value="swift">快速恢复与止损复核</option>
              <option value="resilience">持续止损与渐进恢复</option>
              <option value="guard">动作衰减监测与止损</option>
              <option value="memory">策略记忆与自动择优</option>
              <option value="rapid">快速衰减识别与恢复</option>
              <option value="continual">衰减监测与动态回退</option>
              <option value="review">机会复核 · 上轮归档</option>
            </select>
            <select aria-label="长期场景" value={scenario} onChange={(e) => pick(+e.target.value)}>
              {(resilient
                ? resilience
                : protectedActions
                  ? guard
                  : remembered
                    ? memory
                    : fast
                      ? rapid
                      : dynamic
                        ? continual
                        : learning
              ).cases.map((s, i) => (
                <option key={s.id} value={i}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        ) : (
          !importing &&
          !special && (
            <select aria-label="切换实验" value={index} onChange={(e) => open(+e.target.value)}>
              {experiments.map((r, i) => (
                <option key={i} value={i}>
                  {presets.get(r) ?? '本次 ' + (history.length - i)} · {r.name} ·{' '}
                  {count(r.arms.reduce((s, a) => s + a.n, 0))} 人
                </option>
              ))}
            </select>
          )
        )}
      </div>
      {visited && (
        <div hidden={!tracking}>
          <LongValue jump={jump} />
        </div>
      )}
      {optimizing ? (
        <Objective />
      ) : tracking ? null : comparing ? (
        <>
          {observed && <Observed {...observed} example={example} toggle={() => setExample(!example)} />}
          {(!observed || example) && (
            <Decisions
              run={observed ? undefined : run}
              primary={primary}
              reference={reference}
              onLongTerm={(stage) => {
                setJump({ stage })
                setTab('长期价值')
                window.scrollTo(0, 0)
              }}
            />
          )}
        </>
      ) : longitudinal ? (
        resilient ? (
          <Resilience report={resilience} selected={scenario} onSelect={pick} />
        ) : protectedActions ? (
          <Guard report={guard} selected={scenario} onSelect={pick} />
        ) : remembered ? (
          <Memory report={memory} selected={scenario} onSelect={pick} />
        ) : fast ? (
          <Rapid report={rapid} selected={scenario} onSelect={pick} />
        ) : dynamic ? (
          <Continual report={continual} selected={scenario} onSelect={pick} />
        ) : (
          <Learning report={learning} selected={scenario} onSelect={pick} />
        )
      ) : importing ? (
        <EvaluationImport onResult={done} />
      ) : (
        <>
          <div className="ev-filters">
            <label>
              评估策略
              <select
                aria-label="评估策略"
                value={primary}
                onChange={(e) => (+e.target.value === reference ? swap() : setPrimary(+e.target.value))}
              >
                {options}
              </select>
            </label>
            <button className="icon" aria-label="交换策略" onClick={swap}>
              <ArrowLeftRight />
            </button>
            <label>
              参照策略
              <select
                aria-label="参照策略"
                value={reference}
                onChange={(e) => (+e.target.value === primary ? swap() : setReference(+e.target.value))}
              >
                {options}
              </select>
            </label>
            {tab !== '模拟诊断' && (
              <label>
                置信度
                <select
                  aria-label="置信度"
                  value={confidence}
                  onChange={(e) => setConfidence(+e.target.value)}
                >
                  {[0.9, 0.95, 0.99].map((v) => (
                    <option key={v} value={v}>
                      {v * 100}%
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <ExperimentInfo run={run} report={report} />
          {tab === '随机对照' ? (
            <Trial run={run} report={report} />
          ) : tab === '跨轮稳定性' && run.simulation ? (
            <Stability
              sim={run.simulation}
              report={report}
              showStudies={individualStudies.has(run) || autoArchive.has(run)}
            />
          ) : tab === '模拟诊断' && run.simulation ? (
            <Diagnosis sim={run.simulation} report={report} />
          ) : (
            <SamplePlanner report={report} groups={run.arms.length} key={index} />
          )}
          <small className="ev-local">
            本页独立于工作台策略和环境。最近 5
            次实验的汇总仅在当前页面会话保留，刷新前请导出。内置示例可以随时查看。
          </small>
        </>
      )}
      {show && (
        <NewExperiment
          close={() => create(false)}
          start={done}
          initial={
            run.simulation
              ? {
                  seed: run.seed,
                  scenario: run.simulation.scenario,
                  rounds: run.simulation.rounds,
                  ids: run.arms.map((a) => a.id) as CoffeeConfig['ids'],
                }
              : autoConfig
          }
        />
      )}
    </div>
  )
}
