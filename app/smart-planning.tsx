import { useMemo, useState } from 'react'
import { armNames } from '@/lib/confirmation-plan'
import { money, percent, type Experiment, type Policy } from '@/lib/domain'
import { smartPlan } from '@/lib/smart-planning'
import { count, Tag } from './ui'

export function SmartPlanning({ p, set }: { p: Policy; set: (e: Experiment) => void }) {
  const e = p.experiment
  const [min, setMin] = useState('1')
  const [max, setMax] = useState('98')
  const [budget, setBudget] = useState('')
  const result = useMemo(
    () =>
      e &&
      smartPlan(e, {
        minShare: Number(min),
        maxHoldout: Number(max),
        budgetCents:
          budget === ''
            ? undefined
            : /^\d+(\.\d{1,2})?$/.test(budget)
              ? Math.round(Number(budget) * 100)
              : NaN,
        validHours: p.validHours,
      }),
    [e, min, max, budget, p.validHours],
  )
  if (!e?.confirmation) return null
  const c = e.confirmation
  const same = result && armNames.every((arm) => result.split[arm] === e[arm])
  const wait =
    p.hours +
    (c.mode === 'commercial' ? Math.max(p.source === 'coffeebar_1772' ? 168 : 0, c.refundHours) : 0)
  return (
    <div className="preview stack">
      <div className="between">
        <strong>智能实验规划</strong>
        <Tag>{c.mode === 'commercial' ? '净收益确认' : '转化确认试算'}</Tag>
      </div>
      <div aria-live="polite">
        {!result ? (
          <p>
            请核对分组、基线和目标。每组最低占比须在 1% 至 33%
            之间，不触达上限不能低于最低占比。预算最多保留两位小数。
            {c.mode === 'commercial' && '请填入大于零的标准差及两项检出差额。'}
          </p>
        ) : (
          <>
            <p>
              AI / 人工 / 不触达　
              <strong>{armNames.map((arm) => result.split[arm] + '%').join(' / ')}</strong>
            </p>
            <p>
              预计总入组 {count(result.currentTotal)} → <strong>{count(result.total)} 人</strong>
              {result.saved !== 0 &&
                '，' + (result.saved > 0 ? '减少' : '增加') + percent(Math.abs(result.savingsRate))}
              。
            </p>
            {result.plan.commercial ? (
              <p>
                按等标准差初筛，模拟复核 {result.evaluated} 个方案。建议比例下两项比较联合功效约{' '}
                {percent(result.plan.commercial.jointPower)}，需另行验证真实账单分布。
              </p>
            ) : (
              <p>
                AI 对人工需总入组 {count(result.plan.manual.total)} 人，对不触达需{' '}
                {count(result.plan.holdout.total)} 人。每项按 80% 功效规划，已校正三项比较。
              </p>
            )}
            {result.plan.days && (
              <p>
                预计入组 {count(result.current.days!)} → {count(result.plan.days)} 天，末批另等至少{' '}
                {count(wait)} 小时。
              </p>
            )}
            {result.plan.projectedCostCents != null && (
              <p>
                发送与 AI 费用预估 {money(result.current.projectedCostCents)} →{' '}
                {money(result.plan.projectedCostCents)}。
              </p>
            )}
            {c.mode === 'pilot' && e.adaptiveLearning?.objective === 'incremental_net_value' && (
              <small>
                当前仅估算转化确认用量。验证净收益需选择商业确认并填写独立账单的波动和收益假设。
              </small>
            )}
            {result.reasons.map((reason) => (
              <p key={reason}>{reason}</p>
            ))}
          </>
        )}
      </div>
      <details>
        <summary>分组限制与预算</summary>
        <div className="arm-inputs">
          <label>
            每组最低占比（%）
            <input
              type="number"
              min="1"
              max="33"
              value={min}
              onChange={(ev) => setMin(ev.target.value)}
            />
          </label>
          <label>
            不触达占比上限（%）
            <input
              type="number"
              min="1"
              max="98"
              value={max}
              onChange={(ev) => setMax(ev.target.value)}
            />
          </label>
          <label>
            发送与 AI 预算（元）
            <input
              type="number"
              min="0"
              step="0.01"
              placeholder="不限"
              value={budget}
              onChange={(ev) => setBudget(ev.target.value)}
            />
          </label>
        </div>
        <small>
          在限制内优先减少总样本量。费用按两组每人发送一次及每位 AI
          用户决策一次估算。预算只用于试算，不限制实际支出。增加不触达占比前，请评估少发消息的机会成本。
        </small>
      </details>
      <div className="row">
        <button
          type="button"
          disabled={!result?.feasible || !!same}
          onClick={() => {
            if (result?.feasible) set({ ...e, ...result.split })
          }}
        >
          {same ? '草稿已采用该比例' : '应用建议到草稿'}
        </button>
        <small>仅修改草稿比例，已发布实验保持原分组。</small>
      </div>
    </div>
  )
}
