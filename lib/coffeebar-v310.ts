import base from '../examples/coffeebar-0682.json'
import {
  journeyDefaults,
  sequenceDefaults,
  autopilotDefaults,
  schema,
  autonomyDefaults,
  intelligenceDefaults,
  type Policy,
} from './domain'
import { taBehaviorFeatures } from './ta-feature-schema'

export const experimentPopulationPrefix = 'cb1772_v31_'
export const coldDefaults = { minSamples: 200, explorePercent: 10 }
export const adaptiveDefaults = { minSamples: 200, explorePercent: 30, adaptive: true }
const original = schema.parse(base)
const features = schema.parse({
  ...original,
  features: [...original.features, ...taBehaviorFeatures],
}).features

// The profile receiver and login collector both rely on this contract.
// Keep the template usable from the browser without importing the TA client.
export function coffeebarExperiment(run = 'CB0682_V31_R01'): Policy {
  return schema.parse({
    ...original,
    run,
    name: 'Coffeebar 1772 · 三组召回实验',
    population: experimentPopulationPrefix + run,
    features,
    experiment: { ai: 45, manual: 45, holdout: 10, priority: ['normal'], coldStart: coldDefaults },
  })
}

export function adaptiveCoffeebarExperiment(run = 'CB0682_V32_R01'): Policy {
  const p = coffeebarExperiment(run)
  return schema.parse({
    ...p,
    name: 'Coffeebar 1772 · 自适应三组召回',
    experiment: { ...p.experiment, coldStart: adaptiveDefaults },
  })
}

export function verifiedCoffeebarExperiment(run = 'CB0682_V33_R01'): Policy {
  const p = adaptiveCoffeebarExperiment(run)
  return schema.parse({
    ...p,
    name: 'Coffeebar 1772 · 三组增量验证',
    experiment: {
      ...p.experiment,
      verification: { baselinePercent: 0.5, targetPercent: 0.6, graceMinutes: 30 },
    },
  })
}

export function upliftCoffeebarExperiment(run = 'CB0682_V34_R01'): Policy {
  const p = verifiedCoffeebarExperiment(run)
  return schema.parse({
    ...p,
    name: 'Coffeebar 1772 · 用户增量建模',
    experiment: {
      ...p.experiment,
      uplift: { minPerAction: 30, minLiftPercent: 0 },
    },
  })
}

export function confirmationCoffeebarExperiment(run = 'CB0682_V35_R01'): Policy {
  const p = upliftCoffeebarExperiment(run)
  return schema.parse({
    ...p,
    name: 'Coffeebar 1772 · 三组增量与财务对账',
    experiment: {
      ...p.experiment,
      confirmation: { mode: 'pilot', holdoutBaselinePercent: 0.5, refundHours: 168 },
    },
  })
}

// Start an independent discovery round. A missing tariff is unknown, even
// when the source only exposes a test channel and no message will be sent.
export function learningCoffeebarExperiment(run = 'CB0682_V36_R01'): Policy {
  const p = confirmationCoffeebarExperiment(run)
  return schema.parse({
    ...p,
    name: 'Coffeebar 1772 · 增量净收益与持续学习',
    validHours: 28 * 24,
    experiment: {
      ...p.experiment,
      adaptiveLearning: { objective: 'incremental_net_value' },
    },
  })
}

export function optimizedCoffeebarExperiment(run = 'CB0682_V37_R01'): Policy {
  const p = learningCoffeebarExperiment(run)
  return schema.parse({
    ...p,
    name: 'Coffeebar 1772 · 模型竞争与受控放量',
    experiment: { ...p.experiment, optimization: { layers: 1, coveragePercent: 100 } },
  })
}

export function autonomousCoffeebarExperiment(run = 'CB0682_V38_R01'): Policy {
  const p = optimizedCoffeebarExperiment(run)
  p.name = 'Coffeebar 1772 · 自主学习与商业验证'
  p.experiment!.optimization!.autonomy = { ...autonomyDefaults }
  return schema.parse(p)
}

export function intelligentCoffeebarExperiment(run = 'CB0682_V39_R01'): Policy {
  const p = autonomousCoffeebarExperiment(run)
  p.name = 'Coffeebar 1772 · 智能冷启动与多目标决策'
  p.experiment!.optimization!.intelligence = { ...intelligenceDefaults, family: 'coffeebar_recall' }
  return schema.parse(p)
}

export function commercialCoffeebarExperiment(run = 'CB0682_V40_R01'): Policy {
  const p = intelligentCoffeebarExperiment(run)
  p.name = 'Coffeebar 1772 · 商业增量与联合决策'
  p.experiment!.optimization!.intelligence!.program = {
    bank: p.actions
      .filter((v) => v.id !== 'no_action')
      .map((v) => ({
        action: v.id,
        channel: 'email',
        content: v.id,
        incentive: 'none',
        manualCount: 0,
      })),
    segment: 'member_progress',
    cadenceMinutes: 30,
    manualReference: '',
  }
  return schema.parse(p)
}

export function adaptiveCommercialExperiment(run = 'CB0682_V41_R01'): Policy {
  const p = commercialCoffeebarExperiment(run)
  p.name = 'Coffeebar 1772 · 逐人策略与自适应决策'
  p.experiment!.optimization!.intelligence!.program!.adaptive = true
  return schema.parse(p)
}

export function autonomousCommercialExperiment(run = 'CB0682_V42_R01'): Policy {
  const p = adaptiveCommercialExperiment(run)
  p.name = 'Coffeebar 1772 · 自主决策与时段优化'
  p.experiment!.optimization!.intelligence!.program!.autopilot = autopilotDefaults
  return schema.parse(p)
}

export function journeyCommercialExperiment(run = 'CB0682_V43_R01'): Policy {
  const p = autonomousCommercialExperiment(run)
  p.name = 'Coffeebar 1772 · 全策略增量验证'
  p.experiment!.optimization!.intelligence!.program!.autopilot!.journey = journeyDefaults
  return schema.parse(p)
}

export function sequentialCommercialExperiment(run = 'CB0682_V44_R01'): Policy {
  const p = journeyCommercialExperiment(run)
  p.name = 'Coffeebar 1772 · 多步决策与商业增量'
  p.experiment!.optimization!.intelligence!.program!.autopilot!.journey!.sequence = {
    ...sequenceDefaults,
  }
  return schema.parse(p)
}

// Pick the matching template, workspace and CLI errors from a single release.
export function coffeebarRelease({
  v44,
  v43,
  v42,
  v41,
  commercial,
  intelligence,
  autonomy,
  optimization,
  learning,
  confirmation,
  uplift,
  verified,
  adaptive,
}: {
  v44?: boolean
  v43?: boolean
  v42?: boolean
  v41?: boolean
  commercial?: boolean
  intelligence?: boolean
  autonomy?: boolean
  optimization?: boolean
  learning?: boolean
  confirmation?: boolean
  uplift: boolean
  verified: boolean
  adaptive: boolean
}) {
  if (v44) return { version: 'V440', create: sequentialCommercialExperiment }
  if (v43) return { version: 'V430', create: journeyCommercialExperiment }
  if (v42) return { version: 'V420', create: autonomousCommercialExperiment }
  if (v41) return { version: 'V410', create: adaptiveCommercialExperiment }
  if (commercial) return { version: 'V400', create: commercialCoffeebarExperiment }
  if (intelligence) return { version: 'V390', create: intelligentCoffeebarExperiment }
  if (autonomy) return { version: 'V380', create: autonomousCoffeebarExperiment }
  if (optimization) return { version: 'V370', create: optimizedCoffeebarExperiment }
  if (learning) return { version: 'V360', create: learningCoffeebarExperiment }
  if (confirmation) return { version: 'V350', create: confirmationCoffeebarExperiment }
  if (uplift) return { version: 'V340', create: upliftCoffeebarExperiment }
  if (verified) return { version: 'V330', create: verifiedCoffeebarExperiment }
  if (adaptive) return { version: 'V320', create: adaptiveCoffeebarExperiment }
  return { version: 'V310', create: coffeebarExperiment }
}

export function isCoffeebarExperiment(p: Policy): boolean {
  return !!(
    p.experiment?.coldStart &&
    p.id === original.id &&
    p.source === original.source &&
    p.property === original.property &&
    p.point === original.point &&
    p.identity === original.identity &&
    p.identityType === 'account_id' &&
    p.population === experimentPopulationPrefix + p.run &&
    p.mode === 'realtime' &&
    p.algorithm === 'contextual' &&
    p.event === 'login' &&
    p.hours === 72 &&
    !p.audienceSync &&
    !p.revenue &&
    !p.monitor &&
    !p.warmStart &&
    !p.multiTouch &&
    p.learning !== 'recent' &&
    JSON.stringify(p.features) === JSON.stringify(features) &&
    JSON.stringify(p.actions) === JSON.stringify(original.actions)
  )
}
