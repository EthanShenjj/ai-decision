import type { GuardReport, GuardCase } from '@/lib/guard-report'
import { Metrics } from './evaluation-report'
import { Chart, title } from './evaluation-rapid'
import { delta, range, wins } from './evaluation-learning'
import { count, Table } from './ui'

const money = (c: number) => (c / 100).toFixed(2)
const rate = (v: number | null) => (v == null ? '—' : (100 * v).toFixed(2) + '%')
const ratio = (v: number, n: number) => (n ? v + ' / ' + n : '无样本')
const change = (before: number, after: number) => count(before) + ' → ' + count(after)
const cash = (before: number, after: number) => money(before) + ' → ' + money(after)
const mood = (s: GuardCase) =>
  s.id === 'rebound'
    ? '第 5 月渠道响应突降，第 9 月恢复到最初水平。'
    : s.id === 'shock'
      ? '第 5 月起，部分会员对新品推送和赠品短信的响应突然下降，此后保持低位。'
      : s.id === 'return'
        ? '第 5 月起个体差异消失，第 9 月起再次出现。'
        : s.id === 'fade'
          ? '第 5 月起个体差异消失并持续至年末。'
          : '全年保持相同类型的行为响应。'

export function GuardDetail({ s }: { s: GuardCase }) {
  const a = s.all
  return (
    <div className="ev-blocks ev-learning-detail">
      <section>
        <h2>{s.name} · 每月净收益差</h2>
        <p>{mood(s)}金额按每 2 万次决策折算为元。</p>
        <div className="ev-rapid-key">
          <span>较滚动分群最优</span>
          <span>较冻结首月 AI</span>
          {['shock', 'rebound', 'fade', 'return'].includes(s.id) && (
            <span>{s.id === 'shock' || s.id === 'rebound' ? '响应下降期' : '差异消失期'}</span>
          )}
        </div>
        <Chart s={s} />
        <details>
          <summary>逐月查看衰减、止损和探索</summary>
          <Table
            heads={[
              '月份',
              '较分群（元）',
              '较冻结 AI（元）',
              '优势不足切换',
              '衰减切换',
              '止损切换',
              '赠品短信',
              '新旧分歧',
              '定向抽中',
              '总探索率',
            ]}
          >
            {s.months.map((m) => (
              <tr key={m.month}>
                <td>{m.month} 月</td>
                <td>{delta(m.gain)}</td>
                <td>{delta(m.learning)}</td>
                <td>{count(m.margin)}</td>
                <td>{count(m.decay)}</td>
                <td>{count(m.stop)}</td>
                <td>{count(m.gift)}</td>
                <td>{count(m.contests)}</td>
                <td>{m.targeted}</td>
                <td>{rate(m.exploration)}</td>
              </tr>
            ))}
          </Table>
        </details>
        <p>
          全年有 {count(a.switches)} 次常规推荐被改选，其中高成本优势不足 {count(a.margin)} 次、响应衰减{' '}
          {count(a.decay)} 次、净收益止损 {count(a.stop)}{' '}
          次。相对同一模型保护前的首选，改选的模拟期望净收益差为每 2 万次 {delta(a.expectedSwitch)} 元。
        </p>
        <small>
          切换按探索抽样前的单次推荐计数，持续生效会重复计入。止损会暂停常规分配和定向探索，仍有少量随机复查。改选的期望差仅用于模拟诊断，不代表两个独立策略的实际收益差。
        </small>
      </section>
      <section>
        <h2>各分群贡献了多少收益</h2>
        <Table
          heads={[
            '分群',
            '较分群基准（元）',
            '较冻结 AI（元）',
            '改选次数',
            '赠品短信',
            '分群未选短信时 AI 选短信',
            '该部分净差（元）',
          ]}
        >
          {s.groups.map((g) => (
            <tr key={g.name}>
              <td>{g.name}</td>
              <td>{delta(g.stage)}</td>
              <td>{delta(g.frozen)}</td>
              <td>{count(g.switches)}</td>
              <td>{count(g.gift)}</td>
              <td>{count(g.mismatch)}</td>
              <td>{delta(g.mismatchDelta)}</td>
            </tr>
          ))}
        </Table>
        <small>
          次数为 12 条路径全年合计。金额统一按每 2 万次全体决策折算，各分群贡献可加总。最后一列仅含 AI
          选赠品短信而分群基准选了其他动作的记录。
        </small>
      </section>
      <section>
        <h2>全年与最后四个月的配对检验</h2>
        <Table heads={['参照', '窗口', '差额（元）', '胜 / 平 / 负', '校正区间（元）', '判断']}>
          {(
            [
              ['滚动分群最优', '全年', s.stage.full],
              ['滚动分群最优', '最后四个月', s.stage.last],
              ['冻结首月 AI', '全年', s.frozen.full],
              ['冻结首月 AI', '最后四个月', s.frozen.last],
            ] as const
          ).map(([name, window, v]) => (
            <tr key={name + window}>
              <td>{name}</td>
              <td>{window}</td>
              <td>{delta(v.mean)}</td>
              <td>{wins(v)}</td>
              <td>{range(v)}</td>
              <td>{v.stable ? '通过' : v.high !== null && v.high < 0 ? '显著落后' : '未证实领先'}</td>
            </tr>
          ))}
        </Table>
        <small>
          该场景所在实验共校正 {s.tests} 次。触达和核销补贴成本为每 2 万次 {money(a.spend)}{' '}
          元，已计入净收益。模型探索预期损失为 {money(a.cost)} 元，不重复扣减。
        </small>
      </section>
    </div>
  )
}

function Stress({ r }: { r: GuardReport }) {
  const test = r.cases.find((s) => s.id === 'shock')!
  return (
    <section className="ev-guard-stress">
      <h2>压力测试 · 渠道效果突然下降</h2>
      <p>
        第 5 月起，首单新客的新品推送购买率从 17.5% 降至 3%，临近升级和加购未付的赠品短信购买率从 50%
        降至 10%。模型不知道变化时间。压力测试独立校正 {r.stressTests} 次，未计入八个常规场景。
      </p>
      <Table
        heads={[
          '受影响分群',
          '动作',
          '30 天内预警',
          '60 天内预警',
          '触发止损',
          '第 5 月上半月 → 下半月',
          '第 1–4 月',
          '第 5–8 月',
          '第 9–12 月',
        ]}
      >
        {r.stress.map((g) => (
          <tr key={g.segment}>
            <td>{g.segment}</td>
            <td>{g.action}</td>
            <td>{ratio(g.alarm30, g.atRisk)}</td>
            <td>{ratio(g.alarm60, g.atRisk)}</td>
            <td>{g.id === 'gift' ? ratio(g.halted, g.atRisk) : '低成本动作'}</td>
            <td>
              {change(
                g.cases.reduce((n, p) => n + p.firstBatch, 0),
                g.cases.reduce((n, p) => n + p.nextBatch, 0),
              )}
            </td>
            <td>{change(g.oldBefore, g.before)}</td>
            <td>{change(g.oldAfter, g.after)}</td>
            <td>{change(g.oldLast, g.last)}</td>
          </tr>
        ))}
      </Table>
      <small>
        第 5 月一列比较新版前后两个半月的实际分配次数。最后三列比较同批上版与新版的分配次数。预警以第 5
        月第一批决策时尚未预警的路径为分母，包含最终未触发的路径。每条路径的每种动作只记首次预警。
      </small>
      <details>
        <summary>预警后有没有再次放量</summary>
        <p>
          模拟中渠道效果一直没有恢复。动作分配减少后，最近 90 天的样本可能降到 100
          条以下，原有保护也会随之解除。 下表每格为实际分配次数和未达到监测门槛的路径数，共{' '}
          {r.config.paths} 条路径。
        </p>
        <Table heads={['时间', ...r.stress.map((g) => g.segment + ' · ' + g.action)]}>
          {r.stress[0].periods.map((_, i) => (
            <tr key={i}>
              <td>
                {5 + Math.floor(i / 2)} 月{i % 2 ? '下' : '上'}半月
              </td>
              {r.stress.map((g) => (
                <td key={g.segment}>
                  {count(g.periods[i].assigned)} 次 · {g.periods[i].underMinimum} 条样本不足
                </td>
              ))}
            </tr>
          ))}
        </Table>
      </details>
      <p>
        压力测试全年每 2 万次较滚动分群 {delta(test.stage.full.mean)} 元，较冻结 AI{' '}
        {delta(test.frozen.full.mean)} 元。长期判断为{title(test)}。
      </p>
    </section>
  )
}
function Steady({ r }: { r: GuardReport }) {
  return (
    <section className="ev-guard-steady">
      <h2>环境平稳时，保护会不会过度</h2>
      <p>
        这六个场景的真实响应关系全年保持不变。预警意味着近期已执行动作的净收益低于模型预期，也可能来自随机波动或预测偏差。
      </p>
      <Table
        heads={[
          '场景',
          '预警 / 可监测期',
          '预警占比',
          '衰减切换',
          '止损切换',
          '改选期望差为负 / 有改选的分群期',
          '改选期望净差（元）',
        ]}
      >
        {r.cases
          .filter((s) => !['fade', 'return', 'shock'].includes(s.id))
          .map(({ id, name, all: a }) => (
            <tr key={id}>
              <td>{name}</td>
              <td>{ratio(a.alerts, a.observed)}</td>
              <td>{rate(a.alarmRate)}</td>
              <td>{count(a.decay)}</td>
              <td>{count(a.stop)}</td>
              <td>{ratio(a.adverse, a.changedPeriods)}</td>
              <td>{delta(a.expectedSwitch)}</td>
            </tr>
          ))}
      </Table>
      <small>
        每个分群的每种动作每半月计一期，至少有 100
        条监测样本才进入分母。改选期望净差同时包含高成本余量、响应衰减和止损，按每 2
        万次全体决策折算。模拟真值只在结算后用于复核。
      </small>
    </section>
  )
}

function Matched({ r }: { r: GuardReport }) {
  const e = r.recovery
  const regular = r.cases.filter((s) => s.id !== 'shock')
  const total = (key: 'contests' | 'targeted' | 'supported' | 'currentPeriods') =>
    regular.reduce((n, s) => n + s.all[key], 0)
  return (
    <>
      <section className="ev-guard-paired">
        <h2>和上版 AI 比，少花的钱能否转成净收益</h2>
        <p>
          四个场景用这批新数据重跑了上版「策略记忆与自动择优」。箭头从上版指向新版。金额按每 2
          万次折算，包含所有探索和实际发生的成本。
        </p>
        <Table
          heads={[
            '场景',
            '全年赠品短信次数',
            '营销支出（元）',
            '全年净差（元）',
            '全年校正区间',
            '后四个月净差（元）',
            '后四个月校正区间',
          ]}
        >
          {r.prior.map((p) => {
            const a = r.cases.find((c) => c.id === p.id)!.all,
              b = p.previous
            return (
              <tr key={p.id}>
                <td>{p.name}</td>
                <td>{change(b.gift, a.gift)}</td>
                <td>{cash(b.spend, a.spend)}</td>
                <td>{delta(p.full.mean)}</td>
                <td>{range(p.full)}</td>
                <td>{delta(p.last.mean)}</td>
                <td>{range(p.last)}</td>
              </tr>
            )
          })}
        </Table>
        <small>
          上版与新版分别积累自己的反馈，四个场景、两个窗口共校正 {r.pairedTests}{' '}
          次。区间跨零时，暂不能确认差异。两个版本的首月保护不同，各自冻结本版初始策略。
        </small>
        <details>
          <summary>查看各分群的收入、支出和净收益变化</summary>
          <Table
            heads={[
              '场景',
              '分群',
              '赠品短信增减',
              '成交收入差（元）',
              '营销支出差（元）',
              '净收益差（元）',
            ]}
          >
            {r.prior.flatMap((p) =>
              p.contributions.map((g) => (
                <tr key={p.id + g.segment}>
                  <td>{p.name}</td>
                  <td>{g.segment}</td>
                  <td>{count(g.gift)}</td>
                  <td>{delta(g.gross)}</td>
                  <td>{delta(g.spend)}</td>
                  <td>{delta(g.net)}</td>
                </tr>
              )),
            )}
          </Table>
          <small>
            各列均为新版减上版。次数为全年合计，金额按全体每 2
            万次决策折算。营销支出差为负表示节省。各分群的净收益变化可加总，仅用于解释全年结果。
          </small>
        </details>
      </section>
      <section className="ev-guard-target">
        <h2>定向探索有没有让新模型得到更多验证</h2>
        <p>
          八个常规场景共出现 {count(total('contests'))} 次新旧模型推荐分歧，其中{' '}
          {count(total('targeted'))} 次抽中定向探索。共有 {count(total('supported'))}{' '}
          个分群期的样本达到比较门槛，其中 {count(total('currentPeriods'))}{' '}
          个分群期由新模型胜出。下表列出有同批上版对照的四个场景。
        </p>
        <Table
          heads={[
            '场景',
            '新旧推荐分歧',
            '执行新推荐比例',
            '新版定向抽中',
            '样本充分的分群期',
            '新模型获选期',
            '新版总探索率',
          ]}
        >
          {r.prior.map((p) => {
            const a = r.cases.find((c) => c.id === p.id)!.all,
              b = p.previous
            return (
              <tr key={p.id}>
                <td>{p.name}</td>
                <td>{change(b.contests, a.contests)}</td>
                <td>
                  {rate(b.selectedNewRate)} → {rate(a.selectedNewRate)}
                </td>
                <td>{count(a.targeted)}</td>
                <td>{change(b.supported, a.supported)}</td>
                <td>{change(b.currentPeriods, a.currentPeriods)}</td>
                <td>{rate(a.exploration)}</td>
              </tr>
            )
          })}
        </Table>
        <small>
          仅在同一分群保留了历史模型、且新旧模型推荐不同的会员中做定向探索。执行新推荐比例含常规抽样，破折号表示没有分歧。每条路径每个分群每半月计一期，同一验证窗口可能跨期。历史模型可因证据不足继续保留。
        </small>
        <p>
          个体差异重现后，新版恢复 {ratio(e.current.restored, e.current.eligible)}{' '}
          个符合条件的分群实例，持续 30 天的有 {e.current.held} 个。若差异一直消失，同批实例中有{' '}
          {e.current.falseReturn} 个误重启。上版对应恢复{' '}
          {ratio(e.previous.restored, e.previous.eligible)} 个，误重启 {e.previous.falseReturn} 个。
        </p>
      </section>
    </>
  )
}
export function Guard({
  report: r,
  selected,
  onSelect,
}: {
  report: GuardReport
  selected?: number
  onSelect?: (n: number) => void
}) {
  const regular = r.cases.filter((s) => s.id !== 'shock')
  const changes = regular.reduce((n, s) => n + s.all.switches, 0)
  return (
    <div className="ev-blocks ev-learning ev-guard">
      <section>
        <h2>CoffeeBar · 动作衰减监测与止损</h2>
        <p>
          全新模拟样本 · 每场景 {r.config.paths} 条独立路径，每条先随机分配 {count(r.config.warm)}{' '}
          人，再按每月 {count(r.config.batch * 2)} 次决策持续评估一年。AI 每半月复查，每季度完整拟合。
        </p>
        <Metrics
          values={[
            [
              '稳定超过分群最优',
              ratio(regular.filter((s) => s.stage.stable).length, regular.length),
              '按月更新的历史最优合法动作',
            ],
            [
              '稳定超过冻结 AI',
              ratio(regular.filter((s) => s.frozen.stable).length, regular.length),
              '固定首月初始模型与保护规则',
            ],
            [
              '同时稳定超过两者',
              ratio(regular.filter((s) => s.both).length, regular.length),
              '全年和最后四个月均通过',
            ],
            ['保护规则改选', count(changes), '八个常规场景的推荐切换次数'],
          ]}
        />
        <p className="ev-assumption">
          <b>单独验证动作效果突降。</b> 我们在原有八个场景之外，模拟第 5
          月开始的推送和短信效果下滑。新旧两版均使用同一批合成会员，策略只能根据已结算的实际分配学习。
        </p>
      </section>
      <section className="ev-learning-overview">
        <h2>哪些场景能稳定领先</h2>
        <p>
          每 2 万次决策的净收益差，单位为元。正数表示领先。选择场景查看每月表现、分群贡献和校正区间。
        </p>
        <Table
          heads={[
            '场景',
            '较分群全年',
            '较分群后四个月',
            '较冻结 AI 全年',
            '较冻结 AI 后四个月',
            '长期判断',
          ]}
        >
          {r.cases.map((s, i) => (
            <tr key={s.id} className={selected === i ? 'ev-focus' : ''}>
              <td>
                {onSelect ? (
                  <button type="button" aria-pressed={i === selected} onClick={() => onSelect(i)}>
                    {s.name}
                  </button>
                ) : (
                  <a href={'#case-' + s.id}>{s.name}</a>
                )}
                {s.id === 'shock' && <small>独立压力测试</small>}
              </td>
              <td>{delta(s.stage.full.mean)}</td>
              <td>{delta(s.stage.last.mean)}</td>
              <td>{delta(s.frozen.full.mean)}</td>
              <td>{delta(s.frozen.last.mean)}</td>
              <td>{title(s)}</td>
            </tr>
          ))}
        </Table>
        <small>
          每个参照在两个窗口都需要至少 7 胜且 95% 校正区间下限大于零。八个常规场景按路径配对，共校正{' '}
          {r.primary} 次。滚动分群最优按历史实际平均净收益选择动作，包含不触达。
        </small>
      </section>
      {selected !== undefined && <GuardDetail s={r.cases[selected]} />}
      <Stress r={r} />
      <Steady r={r} />
      <Matched r={r} />
      {selected === undefined &&
        r.cases.map((s) => (
          <details key={s.id} open id={'case-' + s.id}>
            <summary>
              {s.name} · {title(s)}
            </summary>
            <GuardDetail s={s} />
          </details>
        ))}
      <small>
        每批都是新合成会员。模拟真值只用于事后诊断。结果不能直接推断真实经营收益或同一会员的长期留存。
      </small>
    </div>
  )
}
