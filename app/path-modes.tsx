import { CheckCircle2, Split, UserRoundCheck } from 'lucide-react'
import { type Algorithm, type Policy } from '@/lib/domain'
import { explanations, isLearningMode, journeyPolicy, learningModes, modeNames } from '@/lib/paths'
import { Tag, type Props } from './ui'

export function DecisionPicker({
  value,
  onChange,
}: {
  value: Algorithm
  onChange: (a: Algorithm) => void
}) {
  return (
    <div className="decision-picker" role="group" aria-label="决策模式">
      {learningModes.map((a) => {
        const Icon = a === 'thompson' ? Split : UserRoundCheck
        return (
          <button key={a} type="button" aria-pressed={value === a} onClick={() => onChange(a)}>
            <span className="between">
              <Icon />
              {value === a && <CheckCircle2 />}
            </span>
            <strong>{modeNames[a]}</strong>
            <small>{explanations[a]}</small>
          </button>
        )
      })}
    </div>
  )
}
export function ModeInfo({ p }: { p: Policy }) {
  return (
    <div className="mode-info">
      <div className="row">
        <Tag>{modeNames[p.algorithm]}</Tag>
        {p.audienceSync ? '批量决策 → TA 分群' : p.mode === 'batch' ? '批量预计算' : '实时计算'} ·{' '}
        {p.event} / {p.hours} 小时
      </div>
      {isLearningMode(p.algorithm) && <p>{explanations[p.algorithm]}</p>}
    </div>
  )
}
// Only switch bindings here. Editing a live policy always requires a new revision and run.
export function ExampleSwitch({
  s,
  b,
  select,
  fallback = null,
}: Pick<Props, 's' | 'b' | 'select'> & { fallback?: React.ReactNode }) {
  const examples = learningModes.map((a) =>
    s.bindings.find(
      (v) => v.config.id === journeyPolicy(a).id && v.version === 1 && v.config.algorithm === a,
    ),
  )
  if (s.env !== 'simulation' || !examples.some((v) => v?.id === b.id) || examples.some((v) => !v))
    return fallback
  return (
    <div className="example-switch" role="group" aria-label="切换决策示例">
      {examples.map(
        (v) =>
          v && (
            <button key={v.id} aria-pressed={v.id === b.id} onClick={() => select(v.id)}>
              {v.config.algorithm === 'thompson' ? <Split /> : <UserRoundCheck />}
              {modeNames[v.config.algorithm]}
            </button>
          ),
      )}
    </div>
  )
}
