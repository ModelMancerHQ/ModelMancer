// Other model vendors for the command. The engine reasons in Claude tiers (its quality data is
// Claude's); a vendor maps each tier to its own model with the same role and, where one exists,
// the same list price. The mapping is a reasoned starting point, not a measurement: receipts from
// real work are what calibrate it.

import type { Effort, Tier } from '../core/models'
import { PRICES } from '../core/models'

export type Vendor = 'claude' | 'openai'

export interface VendorModel {
  id: string
  name: string
  /** USD per million tokens, list price, short prompts. */
  price: { input: number; cachedInput: number; output: number }
  /** Reasoning efforts the model accepts, as the vendor names them. */
  efforts: readonly Effort[]
}

/** When the OpenAI facts below were checked. */
export const OPENAI_CHECKED = '2026-12-12'

/**
 * OpenAI's GPT-6 models by role. Sources: developers.openai.com/api/docs/models and /pricing,
 * checked on OPENAI_CHECKED. OpenAI's own words: Luna "most efficient" (high volume), Sol the
 * "go-to model for everyday work, from coding to powering agents", Astra for "your hardest
 * projects". Luna and Sol cost the same as Haiku and Sonnet; Astra costs twice Opus. There is no
 * model above Astra, so Fable has no counterpart. Terra ($1/$5) sits between Luna and Sol and is
 * not used: no Claude tier has its role.
 */
export const OPENAI: Partial<Record<Tier, VendorModel>> = {
  haiku: { id: 'gpt-6-luna', name: 'GPT-6 Luna', price: { input: 0.1, cachedInput: 0.01, output: 0.5 }, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  // The full effort list for 6.2 Sol is not published; it rejects only `none` and `minimal` like 6.1 Sol.
  sonnet: { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', price: { input: 2, cachedInput: 0.1, output: 10 }, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  opus: { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', price: { input: 8, cachedInput: 0.4, output: 40 }, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
}

/** The vendor's model for a tier, or null where it has none. */
export function vendorModel(vendor: Vendor, tier: Tier): VendorModel | null {
  return vendor === 'openai' ? (OPENAI[tier] ?? null) : null
}

/** Tiers the vendor offers. */
export const vendorTiers = (vendor: Vendor, tiers: readonly Tier[]): Tier[] => tiers.filter((t) => vendor !== 'openai' || !!OPENAI[t])

/**
 * How much the vendor's model costs relative to the Claude tier the engine priced, for the same
 * tokens: the output price ratio (input and cached-input ratios are equal for every pair here).
 */
export function priceRatio(vendor: Vendor, tier: Tier): number {
  const m = vendorModel(vendor, tier)
  return m ? m.price.output / PRICES[tier].output : 1
}

/** The vendor's effort for the engine's: the nearest one the model accepts, never lower. */
export function vendorEffort(m: VendorModel, e: Effort): Effort {
  const order: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']
  return order.slice(order.indexOf(e)).find((x) => m.efforts.includes(x)) ?? m.efforts[m.efforts.length - 1]!
}

/** Floor names a vendor's users know, mapped to tiers. */
export const FLOOR_ALIASES: Record<string, Tier> = { luna: 'haiku', sol: 'sonnet', astra: 'opus' }
