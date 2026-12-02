/**
 * OpenAI Responses API adapter (D7, "Provider notes" in SPEC.md).
 *
 * - `client.responses.stream()` + `finalResponse()`; output_text deltas go to onText.
 * - Function tools with `strict: true` and the shared JSON Schema; tool_choice auto, parallel calls on.
 * - Stateless: `store: false` with encrypted reasoning included, so reasoning items can be replayed.
 *   An assistant message produced by this provider and model is replayed from its native output
 *   items (in order, via the SDK's toResponseInputItems); anything else is rebuilt from neutral blocks.
 * - `prompt_cache_key` is a hash of the instructions and tools, so turns of every run share a cache.
 * - Usage: OpenAI's input_tokens include cached tokens. Neutral Usage counts uncached input
 *   separately, so inputTokens = input_tokens - cached_tokens - cache_write_tokens.
 * - Model id and effort come from config; no temperature/top_p.
 * The API key is read from OPENAI_API_KEY only and never logged (D11).
 * Tests: test/openai.test.ts (mocked client, no network).
 */
import { createHash } from "node:crypto";
import OpenAI from "openai";
import { toResponseInputItems } from "openai/lib/responses/ResponseInputItems";
import type {
  Response,
  ResponseCreateParamsStreaming,
  ResponseInputItem,
  ResponseOutputItem,
} from "openai/resources/responses/responses";
import { ProviderError, type ProviderErrorKind } from "../errors.js";
import type { Pricing } from "../pricing.js";
import type { Block, Message, ModelRequest, ModelResponse, Provider, StopReason, Usage } from "../types.js";

export type OpenAIEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export type OpenAIStreamBody = Omit<ResponseCreateParamsStreaming, "stream">;

/** The slice of the SDK client this adapter uses, so tests can inject a mock. */
export interface OpenAIClientLike {
  responses: {
    stream(
      body: OpenAIStreamBody,
      options?: { signal?: AbortSignal },
    ): {
      on(event: "response.output_text.delta", listener: (event: { delta: string }) => void): unknown;
      finalResponse(): Promise<Response>;
    };
  };
}

export interface OpenAIProviderOptions {
  model: string;
  effort?: OpenAIEffort;
  pricing: Pricing;
  client?: OpenAIClientLike;
  env?: NodeJS.ProcessEnv;
}

export const OPENAI = "openai";

export function openaiProvider(opts: OpenAIProviderOptions): Provider {
  const client = opts.client ?? defaultClient(opts.env ?? process.env);
  const model = opts.model;
  return {
    name: OPENAI,
    model,
    costMicros: (usage, m) => opts.pricing.costMicros(usage, m),
    async complete(req, onText) {
      const body = buildOpenAIRequest(req, model, opts.effort);
      let response: Response;
      try {
        const stream = client.responses.stream(body, { signal: req.signal });
        stream.on("response.output_text.delta", (event) => onText(event.delta));
        response = await stream.finalResponse();
      } catch (err) {
        throw mapOpenAIError(err, req.signal);
      }
      if (response.status === "failed") throw new ProviderError(OPENAI, "server");
      return parseOpenAIResponse(response, model);
    },
  };
}

function defaultClient(env: NodeJS.ProcessEnv): OpenAIClientLike {
  const apiKey = env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY is not set");
  return new OpenAI({ apiKey }) as unknown as OpenAIClientLike;
}

export function buildOpenAIRequest(req: ModelRequest, model: string, effort?: OpenAIEffort): OpenAIStreamBody {
  const tools = req.tools.map((t) => ({
    type: "function" as const,
    name: t.name,
    description: t.description,
    parameters: t.parameters,
    strict: true,
  }));
  const cacheKey = createHash("sha256")
    .update(JSON.stringify({ system: req.system, tools }))
    .digest("hex")
    .slice(0, 32);
  const body: OpenAIStreamBody = {
    model,
    instructions: req.system,
    input: req.messages.flatMap((m) => toInputItems(m, model)),
    tools,
    tool_choice: "auto",
    parallel_tool_calls: true,
    max_output_tokens: req.maxOutputTokens,
    store: false,
    include: ["reasoning.encrypted_content"],
    prompt_cache_key: cacheKey,
  };
  if (effort) body.reasoning = { effort };
  return body;
}

function toInputItems(m: Message, model: string): ResponseInputItem[] {
  if (m.role === "assistant") {
    if (m.native && m.native.provider === OPENAI && m.native.model === model) {
      return toResponseInputItems(m.native.content as ResponseOutputItem[]);
    }
    const items: ResponseInputItem[] = [];
    for (const b of m.blocks) {
      if (b.type === "text" && b.text) items.push({ role: "assistant", content: b.text });
      else if (b.type === "tool_call") {
        items.push({ type: "function_call", call_id: b.id, name: b.name, arguments: JSON.stringify(b.input) });
      }
    }
    return items;
  }
  const items: ResponseInputItem[] = [];
  for (const b of m.blocks) {
    if (b.type === "tool_result") items.push({ type: "function_call_output", call_id: b.id, output: b.content });
  }
  const text = m.blocks
    .filter((b): b is Extract<Block, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("\n\n");
  if (text) items.push({ role: "user", content: text });
  return items;
}

export function parseOpenAIResponse(response: Response, requestedModel: string): ModelResponse {
  const blocks: Block[] = [];
  let refused = false;
  for (const item of response.output) {
    if (item.type === "message") {
      for (const part of item.content) {
        if (part.type === "output_text") blocks.push({ type: "text", text: part.text });
        else if (part.type === "refusal") {
          refused = true;
          blocks.push({ type: "text", text: part.refusal });
        }
      }
    } else if (item.type === "function_call") {
      let input: unknown;
      try {
        input = JSON.parse(item.arguments);
      } catch {
        input = item.arguments; // fails zod validation and goes back to the model as an error (D5)
      }
      blocks.push({ type: "tool_call", id: item.call_id, name: item.name, input });
    }
  }
  const hasCalls = blocks.some((b) => b.type === "tool_call");
  let stopReason: StopReason;
  const incomplete = response.status === "incomplete" ? response.incomplete_details?.reason : undefined;
  if (refused || incomplete === "content_filter") stopReason = "refusal";
  else if (incomplete === "max_output_tokens") stopReason = "max_tokens";
  else if (response.status === "incomplete") stopReason = "other";
  else stopReason = hasCalls ? "tool_use" : "end_turn";

  const u = response.usage;
  const cached = u?.input_tokens_details?.cached_tokens ?? 0;
  const cacheWrite = u?.input_tokens_details?.cache_write_tokens ?? 0;
  const usage: Usage = {
    inputTokens: Math.max(0, (u?.input_tokens ?? 0) - cached - cacheWrite),
    outputTokens: u?.output_tokens ?? 0,
    cacheReadTokens: cached,
    cacheWriteTokens: cacheWrite,
  };
  return {
    message: {
      role: "assistant",
      blocks,
      native: { provider: OPENAI, model: requestedModel, content: response.output },
    },
    stopReason,
    usage,
    model: response.model,
  };
}

export function mapOpenAIError(err: unknown, signal?: AbortSignal): unknown {
  if (err instanceof ProviderError) return err;
  if (err instanceof OpenAI.APIUserAbortError || signal?.aborted) return new ProviderError(OPENAI, "aborted");
  if (!(err instanceof OpenAI.APIError)) return err;
  let kind: ProviderErrorKind = "unknown";
  if (err instanceof OpenAI.AuthenticationError || err instanceof OpenAI.PermissionDeniedError) kind = "auth";
  else if (err instanceof OpenAI.RateLimitError) kind = "rate_limit";
  else if (err instanceof OpenAI.BadRequestError || err instanceof OpenAI.UnprocessableEntityError)
    kind = "bad_request";
  else if (err instanceof OpenAI.APIConnectionError) kind = "connection";
  else if (err instanceof OpenAI.InternalServerError) kind = "server";
  return new ProviderError(OPENAI, kind, err.status);
}
