/** OpenAI Responses adapter against a mocked SDK client. No network. */
import OpenAI from "openai";
import type { Response } from "openai/resources/responses/responses";
import { describe, expect, it } from "vitest";
import { ProviderError, UnpricedModelError } from "../src/errors.js";
import { createPricing } from "../src/pricing.js";
import { createProvider } from "../src/providers/index.js";
import { openaiProvider, type OpenAIClientLike, type OpenAIStreamBody } from "../src/providers/openai.js";
import type { Message, ModelRequest } from "../src/types.js";

const MODEL = "test-openai-model";
const pricing = createPricing({
  prices: { [MODEL]: { input: 1_000_000, output: 2_000_000, cacheRead: 100_000, cacheWrite: 0 } },
});

function response(partial: Partial<Response>): Response {
  return {
    id: "resp_1",
    object: "response",
    model: MODEL,
    status: "completed",
    output: [],
    incomplete_details: null,
    usage: {
      input_tokens: 500,
      input_tokens_details: { cached_tokens: 400, cache_write_tokens: 0 },
      output_tokens: 30,
      output_tokens_details: { reasoning_tokens: 10 },
      total_tokens: 530,
    },
    ...partial,
  } as unknown as Response;
}

function mockClient(reply: Response | Error, deltas: string[] = []) {
  const calls: { body: OpenAIStreamBody; options?: { signal?: AbortSignal } }[] = [];
  const client: OpenAIClientLike = {
    responses: {
      stream(body, options) {
        calls.push({ body: structuredClone(body), options });
        const listeners: ((e: { delta: string }) => void)[] = [];
        return {
          on(_event, listener) {
            listeners.push(listener);
            return this;
          },
          async finalResponse() {
            for (const delta of deltas) listeners.forEach((l) => l({ delta }));
            if (reply instanceof Error) throw reply;
            return reply;
          },
        };
      },
    },
  };
  return { client, calls };
}

const request = (messages: Message[]): ModelRequest => ({
  system: "You are a test.",
  tools: [
    {
      name: "get_order",
      description: "Look up",
      parameters: {
        type: "object",
        properties: { n: { type: "integer" } },
        required: ["n"],
        additionalProperties: false,
      },
    },
  ],
  messages,
  maxOutputTokens: 800,
});
const user = (text: string): Message => ({ role: "user", blocks: [{ type: "text", text }] });

const output: unknown[] = [
  { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "enc" },
  {
    type: "message",
    id: "msg_1",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text: "Looking.", annotations: [] }],
  },
  {
    type: "function_call",
    id: "fc_1",
    call_id: "call_a",
    name: "get_order",
    arguments: '{"n":1}',
    status: "completed",
  },
  {
    type: "function_call",
    id: "fc_2",
    call_id: "call_b",
    name: "get_order",
    arguments: '{"n":2}',
    status: "completed",
  },
];

describe("openai provider", () => {
  it("sends strict function tools, stateless reasoning, no sampling params; maps calls and usage", async () => {
    const { client, calls } = mockClient(response({ output } as Partial<Response>), ["Look", "ing."]);
    const p = openaiProvider({ model: MODEL, effort: "low", pricing, client });
    const deltas: string[] = [];
    const res = await p.complete(request([user("orders 1 and 2")]), (d) => deltas.push(d));

    const body = calls[0]!.body;
    expect(body.model).toBe(MODEL);
    expect(body.instructions).toBe("You are a test.");
    expect(body.tools).toEqual([
      {
        type: "function",
        name: "get_order",
        description: "Look up",
        parameters: {
          type: "object",
          properties: { n: { type: "integer" } },
          required: ["n"],
          additionalProperties: false,
        },
        strict: true,
      },
    ]);
    expect(body.tool_choice).toBe("auto");
    expect(body.max_output_tokens).toBe(800);
    expect(body.store).toBe(false);
    expect(body.include).toEqual(["reasoning.encrypted_content"]);
    expect(body.reasoning).toEqual({ effort: "low" });
    expect(body.input).toEqual([{ role: "user", content: "orders 1 and 2" }]);
    expect(typeof body.prompt_cache_key).toBe("string");
    for (const k of ["temperature", "top_p"]) expect(body).not.toHaveProperty(k);

    expect(deltas).toEqual(["Look", "ing."]);
    expect(res.stopReason).toBe("tool_use");
    expect(res.message.blocks).toEqual([
      { type: "text", text: "Looking." },
      { type: "tool_call", id: "call_a", name: "get_order", input: { n: 1 } },
      { type: "tool_call", id: "call_b", name: "get_order", input: { n: 2 } },
    ]);
    expect(res.usage).toEqual({ inputTokens: 100, outputTokens: 30, cacheReadTokens: 400, cacheWriteTokens: 0 });
    expect(p.costMicros(res.usage, MODEL)).toBe(100 + 60 + 40);
  });

  it("echoes native output items to the same model and sends parallel results as function_call_output items", async () => {
    const first = mockClient(response({ output } as Partial<Response>));
    const p = openaiProvider({ model: MODEL, pricing, client: first.client });
    const res = await p.complete(request([user("q")]), () => {});
    const results: Message = {
      role: "user",
      blocks: [
        { type: "tool_result", id: "call_a", content: "{}", isError: false },
        { type: "tool_result", id: "call_b", content: '{"error":{}}', isError: true },
      ],
    };
    const second = mockClient(response({}));
    const p2 = openaiProvider({ model: MODEL, pricing, client: second.client });
    await p2.complete(request([user("q"), res.message, results]), () => {});
    const input = second.calls[0]!.body.input as unknown as Record<string, unknown>[];
    expect(input[0]).toEqual({ role: "user", content: "q" });
    expect(input.slice(1, 5).map((i) => i.type)).toEqual(["reasoning", "message", "function_call", "function_call"]);
    expect(input[1]).toMatchObject({ id: "rs_1", encrypted_content: "enc" });
    expect(input.slice(5)).toEqual([
      { type: "function_call_output", call_id: "call_a", output: "{}" },
      { type: "function_call_output", call_id: "call_b", output: '{"error":{}}' },
    ]);
  });

  it("rebuilds from neutral blocks for a message from another provider", async () => {
    const { client, calls } = mockClient(response({}));
    const p = openaiProvider({ model: MODEL, pricing, client });
    const assistant: Message = {
      role: "assistant",
      blocks: [
        { type: "text", text: "Checking." },
        { type: "tool_call", id: "c1", name: "get_order", input: { n: 1 } },
      ],
      native: { provider: "anthropic", model: "claude-haiku-5-5", content: [] },
    };
    await p.complete(request([user("q"), assistant]), () => {});
    expect((calls[0]!.body.input as unknown[]).slice(1)).toEqual([
      { role: "assistant", content: "Checking." },
      { type: "function_call", call_id: "c1", name: "get_order", arguments: '{"n":1}' },
    ]);
  });

  it("maps refusal, max_output_tokens and content_filter", async () => {
    const refusal = mockClient(
      response({
        output: [
          {
            type: "message",
            id: "m",
            role: "assistant",
            status: "completed",
            content: [{ type: "refusal", refusal: "No." }],
          },
        ],
      } as Partial<Response>),
    );
    expect(
      (await openaiProvider({ model: MODEL, pricing, client: refusal.client }).complete(request([user("x")]), () => {}))
        .stopReason,
    ).toBe("refusal");
    const cut = mockClient(
      response({
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
        output,
      } as Partial<Response>),
    );
    const cutRes = await openaiProvider({ model: MODEL, pricing, client: cut.client }).complete(
      request([user("x")]),
      () => {},
    );
    expect(cutRes.stopReason).toBe("max_tokens");
    const filtered = mockClient(response({ status: "incomplete", incomplete_details: { reason: "content_filter" } }));
    expect(
      (
        await openaiProvider({ model: MODEL, pricing, client: filtered.client }).complete(
          request([user("x")]),
          () => {},
        )
      ).stopReason,
    ).toBe("refusal");
  });

  it("maps typed SDK errors", async () => {
    const h = new Headers();
    for (const [error, kind] of [
      [new OpenAI.RateLimitError(429, {}, "slow", h), "rate_limit"],
      [new OpenAI.AuthenticationError(401, {}, "key", h), "auth"],
      [new OpenAI.APIUserAbortError(), "aborted"],
    ] as const) {
      const { client } = mockClient(error);
      const err = await openaiProvider({ model: MODEL, pricing, client })
        .complete(request([user("x")]), () => {})
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ProviderError);
      expect((err as ProviderError).kind).toBe(kind);
    }
  });

  it("needs OPENAI_API_KEY and a configured price", () => {
    expect(() => createProvider({ provider: "openai", model: MODEL, env: {} })).toThrow(/OPENAI_API_KEY is not set/);
    const p = createProvider({
      provider: "openai",
      model: "unpriced-model",
      env: { OPENAI_API_KEY: "test-not-a-key" },
    });
    expect(() =>
      p.costMicros({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, p.model),
    ).toThrow(UnpricedModelError);
  });
});
