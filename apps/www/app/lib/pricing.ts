// The prices the site states. Keep in step with "Workspace pricing plan" in
// reference/beta-pricing-runbook.md and, once billing is built, with
// autumn.config.ts.
export const PLAN = {
  priceUsd: 50,
  people: 10,
  credits: 2000,
  boxCreditsPerHour: 20,
  aiMarginPercent: 10,
  ownKeyFeePercent: 5,
  topUpMinUsd: 5,
} as const

export const BOX_HOURS_INCLUDED = PLAN.credits / PLAN.boxCreditsPerHour
export const BOX_USD_PER_HOUR = (PLAN.boxCreditsPerHour / 100).toFixed(2)

// For the compare and guide pages, which have no pricing section of their own.
export const PRICE_SENTENCE = `Lor is $${PLAN.priceUsd} a month per workspace for up to ${PLAN.people} people, plus usage, with no per-seat price.`
