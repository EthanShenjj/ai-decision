import type { NextConfig } from 'next'
const config: NextConfig = {
  turbopack: { root: process.cwd() },
  serverExternalPackages: ['deepagents', 'langchain', '@langchain/core'],
  ...(process.env.DECISION_MEMORY_BUILD === '1' && {
    webpack(config) {
      config.cache = { type: 'memory' }
      return config
    },
  }),
  poweredByHeader: false,
  devIndicators: false,
}
export default config
