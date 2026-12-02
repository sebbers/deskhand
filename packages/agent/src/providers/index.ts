/**
 * createProvider from config or the environment. Model ids, max tokens and effort are
 * configuration, never code (SPEC "Provider notes"). Keys come from the environment only (D11).
 *
 * Env: DESKHAND_PROVIDER (anthropic|openai|fake), DESKHAND_MODEL, DESKHAND_EFFORT,
 * DESKHAND_MAX_OUTPUT_TOKENS (read by the caller for runAgent limits), DESKHAND_PRICES,
 * DESKHAND_ALLOW_UNPRICED, ANTHROPIC_API_KEY, OPENAI_API_KEY.
 */
import { createPricing, pricingConfigFromEnv, type ModelPrice, type Pricing } from "../pricing.js";
import type { Provider } from "../types.js";
import { anthropicProvider, type AnthropicClientLike, type AnthropicEffort } from "./anthropic.js";
import { fakeProvider, type FakeTurn } from "./fake.js";
import { openaiProvider, type OpenAIClientLike, type OpenAIEffort } from "./openai.js";

export type ProviderName = "anthropic" | "openai" | "fake";

export interface ProviderConfig {
  provider: ProviderName;
  model: string;
  effort?: string;
  /** Extra prices (micro-dollars per million tokens), merged over DESKHAND_PRICES and the defaults. */
  prices?: Record<string, ModelPrice>;
  allowUnpriced?: boolean;
  /** Fake provider only. */
  script?: FakeTurn[];
  /** Injected SDK clients (tests). */
  anthropicClient?: AnthropicClientLike;
  openaiClient?: OpenAIClientLike;
  env?: NodeJS.ProcessEnv;
}

/** The default for development is the cheap tier. */
export const DEFAULT_MODELS: Record<ProviderName, string | null> = {
  anthropic: "claude-haiku-5-5",
  openai: null, // must be configured
  fake: "fake",
};

const ANTHROPIC_EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);
const OPENAI_EFFORTS = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);

export function providerConfigFromEnv(env: NodeJS.ProcessEnv = process.env): ProviderConfig {
  const provider = (env.DESKHAND_PROVIDER ?? "anthropic") as ProviderName;
  if (!(provider in DEFAULT_MODELS)) throw new Error(`DESKHAND_PROVIDER must be anthropic, openai or fake`);
  const model = env.DESKHAND_MODEL ?? DEFAULT_MODELS[provider];
  if (!model) throw new Error(`DESKHAND_MODEL is required for provider ${provider}`);
  return { provider, model, effort: env.DESKHAND_EFFORT || undefined, env };
}

export function createProvider(config: ProviderConfig): Provider {
  const env = config.env ?? process.env;
  const fromEnv = pricingConfigFromEnv(env);
  const pricing: Pricing = createPricing({
    prices: { ...fromEnv.prices, ...config.prices },
    allowUnpriced: config.allowUnpriced ?? fromEnv.allowUnpriced,
  });
  switch (config.provider) {
    case "anthropic": {
      if (config.effort && !ANTHROPIC_EFFORTS.has(config.effort)) throw new Error(`invalid effort ${config.effort}`);
      return anthropicProvider({
        model: config.model,
        effort: config.effort as AnthropicEffort | undefined,
        pricing,
        client: config.anthropicClient,
        env,
      });
    }
    case "openai": {
      if (config.effort && !OPENAI_EFFORTS.has(config.effort)) throw new Error(`invalid effort ${config.effort}`);
      return openaiProvider({
        model: config.model,
        effort: config.effort as OpenAIEffort | undefined,
        pricing,
        client: config.openaiClient,
        env,
      });
    }
    case "fake":
      return fakeProvider(config.script ?? [], { model: config.model, pricing });
    default:
      throw new Error(`unknown provider ${String(config.provider)}`);
  }
}

export { anthropicProvider, fakeProvider, openaiProvider };
export type { AnthropicClientLike, OpenAIClientLike, FakeTurn };
export { FakeScriptExhausted, lastToolResult, FAKE_USAGE, type FakeTurnSpec, type FakeProvider } from "./fake.js";
