/**
 * A scripted provider for tests, evals in CI and local demos. No network, no key, fixed usage.
 *
 *   fakeProvider([
 *     { toolCalls: [{ name: "find_customer", input: { query: "Ada" } }] },
 *     (req) => ({ text: `Found ${lastToolResult(req)?.content}` }),
 *   ])
 *
 * Each turn emits its text as a few deltas, then its tool calls. Ids are deterministic
 * ("call_<turn>_<index>") unless given. stopReason defaults to tool_use when there are calls,
 * end_turn otherwise. Asking for more turns than scripted throws FakeScriptExhausted.
 * Every request is recorded (deep-copied) in `provider.requests` for assertions.
 */
import { ProviderError } from "../errors.js";
import { createPricing, type Pricing } from "../pricing.js";
import type { Block, ModelRequest, Provider, StopReason, Usage } from "../types.js";

export interface FakeToolCall {
  name: string;
  input: unknown;
  id?: string;
}

export interface FakeTurnSpec {
  text?: string;
  toolCalls?: FakeToolCall[];
  stopReason?: StopReason;
  usage?: Partial<Usage>;
  /** Report a different answering model (fallback). */
  model?: string;
}

export type FakeTurn = FakeTurnSpec | ((req: ModelRequest, turn: number) => FakeTurnSpec | Promise<FakeTurnSpec>);

export interface FakeProviderOptions {
  model?: string;
  pricing?: Pricing;
}

export const FAKE_USAGE: Usage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 };

export class FakeScriptExhausted extends Error {
  constructor(turns: number) {
    super(`fake provider: the loop asked for turn ${turns + 1}, but the script has ${turns} turn(s)`);
    this.name = "FakeScriptExhausted";
  }
}

export interface FakeProvider extends Provider {
  /** Requests seen so far, deep-copied. */
  readonly requests: ModelRequest[];
  /** Turns not yet played. */
  remaining(): number;
}

export function fakeProvider(script: FakeTurn[], opts: FakeProviderOptions = {}): FakeProvider {
  const model = opts.model ?? "fake";
  const pricing = opts.pricing ?? createPricing();
  const requests: ModelRequest[] = [];
  let next = 0;
  return {
    name: "fake",
    model,
    requests,
    remaining: () => script.length - next,
    costMicros: (usage, m) => pricing.costMicros(usage, m),
    async complete(req, onText) {
      if (req.signal?.aborted) throw new ProviderError("fake", "aborted");
      const { signal, ...rest } = req;
      requests.push({ ...structuredClone(rest), signal });
      const entry = script[next];
      if (!entry) throw new FakeScriptExhausted(script.length);
      const turn = next++;
      const spec = typeof entry === "function" ? await entry(req, turn) : entry;
      if (req.signal?.aborted) throw new ProviderError("fake", "aborted");

      const blocks: Block[] = [];
      if (spec.text) {
        for (const piece of spec.text.match(/\S+\s*|\s+/g) ?? []) onText(piece);
        blocks.push({ type: "text", text: spec.text });
      }
      (spec.toolCalls ?? []).forEach((c, i) => {
        blocks.push({ type: "tool_call", id: c.id ?? `call_${turn + 1}_${i + 1}`, name: c.name, input: c.input });
      });
      const hasCalls = blocks.some((b) => b.type === "tool_call");
      return {
        message: { role: "assistant", blocks, native: { provider: "fake", model, content: structuredClone(blocks) } },
        stopReason: spec.stopReason ?? (hasCalls ? "tool_use" : "end_turn"),
        usage: { ...FAKE_USAGE, ...spec.usage },
        model: spec.model ?? model,
      };
    },
  };
}

/** The last tool_result in the request with the given call id, or the last one overall. */
export function lastToolResult(
  req: ModelRequest,
  callId?: string,
): Extract<Block, { type: "tool_result" }> | undefined {
  for (let i = req.messages.length - 1; i >= 0; i--) {
    const blocks = req.messages[i]!.blocks;
    for (let j = blocks.length - 1; j >= 0; j--) {
      const b = blocks[j]!;
      if (b.type === "tool_result" && (!callId || b.id === callId)) return b;
    }
  }
  return undefined;
}
