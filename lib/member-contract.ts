// The same contract is used by the 90-day simulator and the local, offline importer.
// Money and money differences are cents. Rates and rate differences are fractions.
export const cuts = [3, 7, 30, 60, 90] as const
export type Cut = (typeof cuts)[number]
export const channels = ['push', 'email', 'sms'] as const
export type Channel = (typeof channels)[number]
export const arms = ['ai', 'rules', 'none'] as const
export type Arm = (typeof arms)[number]
export type Channels = Record<Channel, number>
export type TrackerMeta = {
  id: string
  revision: number
  source: 'simulation' | 'workbench' | 'external'
  seed: number
  n: number
  asOf: string // ISO UTC
  graceDays: number
  minGain: number
  maxOptout: number
  minLate: number // e.g. -0.005
  version: string
  scope: string
  safe: boolean // no safety red line triggered
  // Totals per NON-overlapping segment, for reconciliation with the upstream ledger
  ledger: Partial<Record<Cut, Totals>>
}
export type Totals = {
  gross: number
  refund: number
  channel: number
  subsidy: number
  orders: number
  organic: number
}
export const rosterHeader = 'experiment_id,revision,player_key,arm,t0,stage,prior,push,email,sms'
export const periodHeader =
  'experiment_id,revision,player_key,end_day,gross,refund,channel,subsidy,orders,organic,push_sent,email_sent,sms_sent,push_delivered,email_delivered,sms_delivered,push_out,email_out,sms_out,complete'
// prior/push/email/sms/complete = 0 or 1. *_out = first withdrawal timestamp (ISO UTC) within this segment, otherwise empty.
// Segments [0,3), [3,7), [7,30), [30,60), [60,90). organic = valid orders without subsidy.
export type TrackerInput = { meta: TrackerMeta; roster: string; periods: string[] }
export type Reading = Totals & {
  enrolled: number
  due: number
  n: number
  prior: number
  payers: number
  repeat: number
  organicRepeat: number
  late: number
  reached: number
  authMissing: Channels
  sent: Channels
  delivered: Channels
  allowed: Channels
  out: Channels
  p90: number
  net: number
  sumSquares: number
}
export type Span = { delta: number; low: number; high: number }
export type Guard = { id: Channel | 'late'; interval: Span | null; state: '通过' | '越界' | '证据不足' }
export type TrackingSlice = {
  day: Cut
  groups: Record<Arm, Reading>
  status: '未采集' | '观察中' | '待补数据' | '完整'
  // Welch differences vs either comparator. Group values cumulative to this day.
  vs: Record<'rules' | 'none', Span | null>
}
export type TrackingView = { stage: string; points: TrackingSlice[]; guards: Guard[] }
export type TrackingReport = {
  meta: TrackerMeta
  overall: TrackingView
  stages: TrackingView[]
  readyAt: string
  verified: boolean
  issues: string[]
  verdict: '数据待核对' | '建议回退' | '可分批扩大' | '暂不扩大' | '仅描述'
  reasons: string[]
}
