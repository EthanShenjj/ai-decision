import type { CoffeeConfig } from '@/lib/evaluation'
import { runCoffeePaced } from '@/lib/evaluation-run'

// No workspace, uploaded data or network access is needed to run a simulation.
self.onmessage = async ({ data }: MessageEvent<CoffeeConfig>) => {
  try {
    const result = await runCoffeePaced(data, (completed) => self.postMessage({ completed }))
    self.postMessage({ result })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : '模拟失败' })
  }
}
