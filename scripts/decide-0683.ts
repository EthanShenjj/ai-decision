import { readFileSync, writeFileSync } from 'node:fs'
import { z } from 'zod'
import { check, player } from '../lib/domain'
import { decide0683 } from '../lib/flow-0683'
import { taTarget } from '../lib/ta'
import { Store } from '../lib/store'

process.loadEnvFile('.env.local')
const [input, run, output] = process.argv.slice(2)
const target = taTarget()
check(
  target?.project === '1772' && target.host === 'https://web-ta-demo.thinkingdata.cn',
  'TA_TARGET_CHANGED',
)
const number = z.union([
  z.number(),
  z
    .string()
    .regex(/^\d+(\.\d+)?$/)
    .transform(Number),
])
const query = z
  .object({
    has_more: z.literal(false),
    returned_rows: z.coerce.number().int().min(10).max(10),
    rows: z
      .array(z.tuple([player, number.nullable(), number.nullable(), number.nullable(), number]))
      .length(10),
  })
  .parse(JSON.parse(readFileSync(input, 'utf8')).data)
// All three actions are candidates for the draft. No recipient data goes into the model.
const rows = query.rows.map(
  ([player_key, order_count, member_progress, total_paid_cents, logins_30d]) => ({
    player_key,
    order_count,
    member_progress,
    total_paid_cents,
    logins_30d,
    webhook_allowed: true,
    email_allowed: true,
  }),
)
const s = new Store('test')
try {
  const plan = decide0683(s, run, rows, target.accounts)
  writeFileSync(output, JSON.stringify(plan), { flag: 'wx', mode: 0o600 })
  console.log({ ...plan, groups: plan.groups.map((g) => [g.name, g.accounts.length]) })
} finally {
  s.db.close()
}
