/**
 * Anthropic Messages API adapter (D7, "Provider notes" in SPEC.md).
 *
 * - Streams with `client.messages.stream()`; text deltas go to onText; `finalMessage()` gives the turn.
 * - Tools are sent with `strict: true`; tool_choice stays auto (forced choice is rejected by current models).
 * - Model, max tokens and effort come from config. No temperature/top_p/top_k.
 * - Prompt caching: one breakpoint on the system prompt (caches tools + system, which render first)
 *   and one on the last block of the conversation, so each turn reuses the previous turns.
 * - An assistant message produced by this provider and model is replayed with its native content
 *   (thinking blocks and all). Anything else is rebuilt from neutral blocks, without thinking.
 * - Parallel tool results go back in one user message, tool_result blocks first.
 * - Errors are mapped from the SDK's typed classes to ProviderError (no message matching).
 * The API key is read from ANTHROPIC_API_KEY only and never logged (D11).
 * Tests: test/anthropic.test.ts (mocked client, no network).
 */
import Anthropic from "@anthropic-ai/sdk";
import { ProviderError, type ProviderErrorKind } from "../errors.js";
import type { Pricing } from "../pricing.js";
import type { Block, Message, ModelRequest, ModelResponse, Provider, StopReason, Usage } from "../types.js";

export type AnthropicEffort = "low" | "medium" | "high" | "xhigh" | "max";

/** The slice of the SDK client this adapter uses, so tests can inject a mock. */
export interface AnthropicClientLike {
  messages: {
    stream(
      body: Anthropic.MessageStreamParams,
      options?: { signal?: AbortSignal },
    ): {
      on(event: "text", listener: (delta: string, snapshot: string) => void): unknown;
      finalMessage(): Promise<Anthropic.Message>;
    };
  };
}

export interface AnthropicProviderOptions {
  model: string;
  effort?: AnthropicEffort;
  pricing: Pricing;
  /** Injected client (tests). Default: a real client with ANTHROPIC_API_KEY from the environment. */
  client?: AnthropicClientLike;
  env?: NodeJS.ProcessEnv;
}

export const ANTHROPIC = "anthropic";

const CACHE = { type: "ephemeral" } as const;

export function anthropicProvider(opts: AnthropicProviderOptions): Provider {
  const client = opts.client ?? defaultClient(opts.env ?? process.env);
  const model = opts.model;
  return {
    name: ANTHROPIC,
    model,
    costMicros: (usage, m) => opts.pricing.costMicros(usage, m),
    async complete(req, onText) {
      const body = buildAnthropicRequest(req, model, opts.effort);
      let message: Anthropic.Message;
      try {
        const stream = client.messages.stream(body, { signal: req.signal });
        stream.on("text", (delta) => onText(delta));
        message = await stream.finalMessage();
      } catch (err) {
        throw mapAnthropicError(err, req.signal);
      }
      return parseAnthropicMessage(message, model);
    },
  };
}

function defaultClient(env: NodeJS.ProcessEnv): AnthropicClientLike {
  const apiKey = env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set");
  return new Anthropic({ apiKey });
}

export function buildAnthropicRequest(
  req: ModelRequest,
  model: string,
  effort?: AnthropicEffort,
): Anthropic.MessageStreamParams {
  const messages = req.messages.map((m) => toAnthropicMessage(m, model));
  markLastBlockForCache(messages);
  const body: Anthropic.MessageStreamParams = {
    model,
    max_tokens: req.maxOutputTokens,
    system: [{ type: "text", text: req.system, cache_control: CACHE }],
    tools: req.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters as Anthropic.Tool.InputSchema,
      strict: true,
    })),
    tool_choice: { type: "auto" },
    messages,
  };
  if (effort) body.output_config = { effort };
  return body;
}

function toAnthropicMessage(m: Message, model: string): Anthropic.MessageParam {
  if (m.role === "assistant") {
    if (m.native && m.native.provider === ANTHROPIC && m.native.model === model) {
      // Echo unchanged: carries thinking blocks and their signatures.
      return { role: "assistant", content: m.native.content as Anthropic.ContentBlockParam[] };
    }
    const content: Anthropic.ContentBlockParam[] = [];
    for (const b of m.blocks) {
      if (b.type === "text" && b.text) content.push({ type: "text", text: b.text });
      else if (b.type === "tool_call") content.push({ type: "tool_use", id: b.id, name: b.name, input: b.input });
    }
    if (content.length === 0) content.push({ type: "text", text: "(no reply)" });
    return { role: "assistant", content };
  }
  // tool_result blocks must come first in a user message.
  const results: Anthropic.ContentBlockParam[] = [];
  const rest: Anthropic.ContentBlockParam[] = [];
  for (const b of m.blocks) {
    if (b.type === "tool_result") {
      results.push({ type: "tool_result", tool_use_id: b.id, content: b.content, is_error: b.isError });
    } else if (b.type === "text") {
      rest.push({ type: "text", text: b.text });
    }
  }
  return { role: "user", content: [...results, ...rest] };
}

/** Breakpoint on the last block of the conversation (multi-turn caching). */
function markLastBlockForCache(messages: Anthropic.MessageParam[]): void {
  const last = messages.at(-1);
  if (!last || last.role !== "user" || !Array.isArray(last.content)) return;
  const i = last.content.length - 1;
  const block = last.content[i];
  if (block && (block.type === "text" || block.type === "tool_result")) {
    last.content[i] = { ...block, cache_control: CACHE };
  }
}

export function parseAnthropicMessage(message: Anthropic.Message, requestedModel: string): ModelResponse {
  const blocks: Block[] = [];
  for (const b of message.content) {
    if (b.type === "text") blocks.push({ type: "text", text: b.text });
    else if (b.type === "tool_use") blocks.push({ type: "tool_call", id: b.id, name: b.name, input: b.input });
    // thinking / redacted_thinking stay in native only
  }
  const usage: Usage = {
    inputTokens: message.usage.input_tokens,
    outputTokens: message.usage.output_tokens,
    cacheReadTokens: message.usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: message.usage.cache_creation_input_tokens ?? 0,
  };
  return {
    message: {
      role: "assistant",
      blocks,
      native: { provider: ANTHROPIC, model: requestedModel, content: message.content },
    },
    stopReason: mapStopReason(message.stop_reason),
    usage,
    model: message.model,
  };
}

export function mapStopReason(reason: Anthropic.StopReason | null): StopReason {
  switch (reason) {
    case "end_turn":
    case "stop_sequence":
      return "end_turn";
    case "tool_use":
      return "tool_use";
    case "max_tokens":
    case "model_context_window_exceeded":
      return "max_tokens";
    case "refusal":
      return "refusal";
    default:
      // pause_turn only happens with server tools, which Deskhand doesn't use.
      return "other";
  }
}

export function mapAnthropicError(err: unknown, signal?: AbortSignal): unknown {
  if (err instanceof ProviderError) return err;
  if (err instanceof Anthropic.APIUserAbortError || signal?.aborted) return new ProviderError(ANTHROPIC, "aborted");
  if (!(err instanceof Anthropic.APIError)) return err;
  let kind: ProviderErrorKind = "unknown";
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) kind = "auth";
  else if (err instanceof Anthropic.RateLimitError) kind = "rate_limit";
  else if (err instanceof Anthropic.OverloadedError) kind = "overloaded";
  else if (err instanceof Anthropic.BadRequestError || err instanceof Anthropic.UnprocessableEntityError)
    kind = "bad_request";
  else if (err instanceof Anthropic.APIConnectionError) kind = "connection";
  else if (err instanceof Anthropic.InternalServerError) kind = "server";
  return new ProviderError(ANTHROPIC, kind, err.status);
}
