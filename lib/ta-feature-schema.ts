import type { Policy } from './domain'

export const taFeatureNames = [
  'order_count',
  'member_progress',
  'total_paid_cents',
  'login_count_30d',
  'active_days_30d',
  'days_since_login',
] as const

// A rolling 30 × 24-hour window can intersect 31 Beijing calendar dates.
export const taBehaviorFeatures: Policy['features'] = [
  { name: 'login_count_30d', type: 'number', required: false, max: 300, values: [] },
  { name: 'active_days_30d', type: 'number', required: false, max: 31, values: [] },
  { name: 'days_since_login', type: 'number', required: false, max: 30, values: [] },
]
