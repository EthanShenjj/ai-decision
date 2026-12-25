import { check, type Policy } from '../domain'

// Map platform-neutral planning choices onto the existing engine's binding flags.
// Connector IDs are independent of the feedback event namespace (Policy.source).
type InputAdapter = { label: string; mode: Policy['mode'] }
type OutputAdapter = {
  label: string
  audienceSync: boolean
  validate: (input: InputAdapter, channels: string[]) => void
}
export const inputs = {
  hermes: { label: 'Hermes Webhook', mode: 'realtime' },
  csv: { label: 'CSV 批量预计算', mode: 'batch' },
} satisfies Record<string, InputAdapter>

export const outputs = {
  attribute: { label: 'TA 属性 → Hermes 分流', audienceSync: false, validate() {} },
  audiences: {
    label: 'TA 互斥分群 → Hermes 分流',
    audienceSync: true,
    validate(input, channels) {
      check(
        input.mode === 'batch' && [...channels].sort().join(',') === 'email,webhook',
        'AGENT_AUDIENCE',
      )
    },
  },
} satisfies Record<string, OutputAdapter>

export function routing(input: keyof typeof inputs, output: keyof typeof outputs, channels: string[]) {
  const source = inputs[input]
  const destination = outputs[output]
  destination.validate(source, channels)
  return { mode: source.mode, audienceSync: destination.audienceSync }
}
