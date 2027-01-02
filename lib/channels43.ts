import { z } from 'zod'
import { check } from './domain'
import { cli, type Command } from './ta'

export const target43 = ['--project-id', '1772', '--host', 'https://web-ta-demo.thinkingdata.cn']
const channels = z.object({
  items: z.array(
    z.object({
      channel_id: z.string().min(1),
      channel_status: z.number(),
      channel_sub_biz_type: z.string(),
      email: z.string().nullish(),
    }),
  ),
})
export async function inventory43(call: Command = cli) {
  const { items } = channels.parse(
    await call([
      'engage-setting',
      'channel',
      'list',
      ...target43,
      '--jq',
      '{items:[.items[]|{channel_id,channel_status,channel_sub_biz_type,email:(if .channel_sub_biz_type=="aws_ses_email" then ((.config|fromjson).emailType) else null end)}]}',
    ]),
  )
  const live = items.filter((x) => x.channel_status === 1)
  const hook = live.filter((x) => x.channel_sub_biz_type === 'webhook').map((x) => x.channel_id)
  const email = live
    .filter((x) => x.channel_sub_biz_type === 'aws_ses_email' && x.email === 'MARKETING')
    .map((x) => x.channel_id)
  return {
    hook,
    email,
    summary: {
      total: items.length,
      enabled: live.length,
      webhook: hook.length,
      marketing: email.length,
    },
  }
}
export function verifyChannels43(
  nodes: { type: string; config: unknown }[],
  catalog: Awaited<ReturnType<typeof inventory43>>,
) {
  for (const n of nodes) {
    if (n.type !== 'webhook_push' && n.type !== 'email_push') continue
    const { channelId } = z
      .object({ channelId: z.union([z.string(), z.number().int().safe()]) })
      .parse(typeof n.config === 'string' ? JSON.parse(n.config) : n.config)
    check(
      (n.type === 'webhook_push' ? catalog.hook : catalog.email).includes(String(channelId)),
      'V430_CHANNEL_DISABLED',
    )
  }
}
