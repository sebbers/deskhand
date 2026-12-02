/** Anthropic adapter against a mocked SDK client: request shapes and response mapping. No network. */
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { ProviderError } from "../src/errors.js";
import { createPricing } from "../src/pricing.js";
import { anthropicProvider, type AnthropicClientLike } from "../src/providers/anthropic.js";
import { createProvider } from "../src/providers/index.js";
import type { Message, ModelRequest } from "../src/types.js";

const MODEL = "claude-haiku-5-5";

function message(partial: Partial<Anthropic.Message>): Anthropic.Message {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: MODEL,
    content: [],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: {
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: 300,
      cache_creation_input_tokens: 40,
    } as Anthropic.Usage,
    ...partial,
  } as Anthropic.Message;
}

function mockClient(reply: Anthropic.Message | Error, deltas: string[] = []) {
  const calls: { body: Anthropic.MessageStreamParams; options?: { signal?: AbortSignal } }[] = [];
  const client: AnthropicClientLike = {
    messages: {
      stream(body, options) {
        calls.push({ body: structuredClone(body), options });
        const listeners: ((d: string, s: string) => void)[] = [];
        return {
          on(_event, listener) {
            listeners.push(listener);
            return this;
          },
          async finalMessage() {
            let snap = "";
            for (const d of deltas) listeners.forEach((l) => l(d, (snap += d)));
            if (reply instanceof Error) throw reply;
            return reply;
          },
        };
      },
    },
  };
  return { client, calls };
}

const request = (messages: Message[], extra: Partial<ModelRequest> = {}): ModelRequest => ({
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
  maxOutputTokens: 1000,
  ...extra,
});

const user = (text: string): Message => ({ role: "user", blocks: [{ type: "text", text }] });

describe("anthropic provider", () => {
  it("sends strict tools, auto tool choice, cache breakpoints, effort and no sampling params", async () => {
    const { client, calls } = mockClient(message({ content: [{ type: "text", text: "Hi there", citations: null }] }), [
      "Hi ",
      "there",
    ]);
    const p = anthropicProvider({ model: MODEL, effort: "low", pricing: createPricing(), client });
    const deltas: string[] = [];
    const res = await p.complete(request([user("hello")]), (d) => deltas.push(d));

    const body = calls[0]!.body;
    expect(body.model).toBe(MODEL);
    expect(body.max_tokens).toBe(1000);
    expect(body.tools).toEqual([
      {
        name: "get_order",
        description: "Look up",
        input_schema: {
          type: "object",
          properties: { n: { type: "integer" } },
          required: ["n"],
          additionalProperties: false,
        },
        strict: true,
      },
    ]);
    expect(body.tool_choice).toEqual({ type: "auto" });
    expect(body.system).toEqual([{ type: "text", text: "You are a test.", cache_control: { type: "ephemeral" } }]);
    expect(body.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "hello", cache_control: { type: "ephemeral" } }] },
    ]);
    expect(body.output_config).toEqual({ effort: "low" });
    for (const k of ["temperature", "top_p", "top_k", "thinking"]) expect(body).not.toHaveProperty(k);

    expect(deltas).toEqual(["Hi ", "there"]);
    expect(res.stopReason).toBe("end_turn");
    expect(res.message.blocks).toEqual([{ type: "text", text: "Hi there" }]);
    expect(res.usage).toEqual({ inputTokens: 10, outputTokens: 5, cacheReadTokens: 300, cacheWriteTokens: 40 });
    expect(res.message.native?.provider).toBe("anthropic");
  });

  it("maps tool_use and echoes native content (thinking included) to the same model", async () => {
    const content = [
      { type: "thinking", thinking: "hmm", signature: "sig" },
      { type: "tool_use", id: "tu_1", name: "get_order", input: { n: 1 }, caller: { type: "direct" } },
      { type: "tool_use", id: "tu_2", name: "get_order", input: { n: 2 }, caller: { type: "direct" } },
    ] as unknown as Anthropic.ContentBlock[];
    const first = mockClient(message({ content, stop_reason: "tool_use" }));
    const p = anthropicProvider({ model: MODEL, pricing: createPricing(), client: first.client });
    const res = await p.complete(request([user("look up 1 and 2")]), () => {});
    expect(res.stopReason).toBe("tool_use");
    expect(res.message.blocks).toEqual([
      { type: "tool_call", id: "tu_1", name: "get_order", input: { n: 1 } },
      { type: "tool_call", id: "tu_2", name: "get_order", input: { n: 2 } },
    ]);

    // Parallel results go back in ONE user message, after the native assistant content.
    const results: Message = {
      role: "user",
      blocks: [
        { type: "tool_result", id: "tu_1", content: '{"n":1}', isError: false },
        { type: "tool_result", id: "tu_2", content: '{"error":"x"}', isError: true },
      ],
    };
    const second = mockClient(message({ content: [{ type: "text", text: "done", citations: null }] }));
    const p2 = anthropicProvider({ model: MODEL, pricing: createPricing(), client: second.client });
    await p2.complete(request([user("look up 1 and 2"), res.message, results]), () => {});
    const msgs = second.calls[0]!.body.messages;
    expect(msgs).toHaveLength(3);
    expect(msgs[1]).toEqual({ role: "assistant", content });
    expect(msgs[2]).toEqual({
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "tu_1", content: '{"n":1}', is_error: false },
        {
          type: "tool_result",
          tool_use_id: "tu_2",
          content: '{"error":"x"}',
          is_error: true,
          cache_control: { type: "ephemeral" },
        },
      ],
    });
    // Only the system prompt and the last block carry breakpoints (max 4 per request).
    expect(JSON.stringify(second.calls[0]!.body).match(/cache_control/g)).toHaveLength(2);
  });

  it("rebuilds from neutral blocks (no thinking) for another model or provider", async () => {
    const assistant: Message = {
      role: "assistant",
      blocks: [
        { type: "text", text: "Checking." },
        { type: "tool_call", id: "c1", name: "get_order", input: { n: 1 } },
      ],
      native: {
        provider: "anthropic",
        model: "claude-opus-5-5",
        content: [{ type: "thinking", thinking: "x", signature: "s" }],
      },
    };
    const { client, calls } = mockClient(message({ content: [] }));
    const p = anthropicProvider({ model: MODEL, pricing: createPricing(), client });
    await p.complete(request([user("q"), assistant]), () => {});
    expect(calls[0]!.body.messages[1]).toEqual({
      role: "assistant",
      content: [
        { type: "text", text: "Checking." },
        { type: "tool_use", id: "c1", name: "get_order", input: { n: 1 } },
      ],
    });
  });

  it("maps refusal, max_tokens, context overflow and pause_turn", async () => {
    const cases: [Anthropic.StopReason, string][] = [
      ["refusal", "refusal"],
      ["max_tokens", "max_tokens"],
      ["model_context_window_exceeded", "max_tokens"],
      ["pause_turn", "other"],
      ["stop_sequence", "end_turn"],
    ];
    for (const [stop, expected] of cases) {
      const { client } = mockClient(message({ stop_reason: stop }));
      const p = anthropicProvider({ model: MODEL, pricing: createPricing(), client });
      expect((await p.complete(request([user("x")]), () => {})).stopReason).toBe(expected);
    }
  });

  it("maps typed SDK errors to ProviderError and passes the abort signal", async () => {
    const h = new Headers();
    const cases: [Error, string][] = [
      [new Anthropic.RateLimitError(429, {}, "slow down", h), "rate_limit"],
      [new Anthropic.AuthenticationError(401, {}, "bad key", h), "auth"],
      [new Anthropic.BadRequestError(400, {}, "bad", h), "bad_request"],
      [new Anthropic.InternalServerError(500, {}, "oops", h), "server"],
      [new Anthropic.APIUserAbortError(), "aborted"],
    ];
    for (const [error, kind] of cases) {
      const { client, calls } = mockClient(error);
      const p = anthropicProvider({ model: MODEL, pricing: createPricing(), client });
      const signal = new AbortController().signal;
      const err = await p.complete(request([user("x")], { signal }), () => {}).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ProviderError);
      expect((err as ProviderError).kind).toBe(kind);
      expect(calls[0]!.options?.signal).toBe(signal);
    }
  });

  it("reads the key from the environment only", () => {
    expect(() => createProvider({ provider: "anthropic", model: MODEL, env: {} })).toThrow(
      /ANTHROPIC_API_KEY is not set/,
    );
    const p = createProvider({ provider: "anthropic", model: MODEL, env: { ANTHROPIC_API_KEY: "test-not-a-key" } });
    expect(p.name).toBe("anthropic");
    expect(
      p.costMicros({ inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, MODEL),
    ).toBe(100_000);
  });
});
