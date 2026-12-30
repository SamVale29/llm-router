import { describe, expect, it } from "vitest";
import { createOpenAICompatibleAdapter } from "@llm-router/adapter-openai-compatible";
import type { ModelDefinition, NormalizedRoutingRequest } from "@llm-router/core";

const model: ModelDefinition = {
  id: "m",
  providerId: "p",
  apiModelId: "api-model",
  displayName: "M",
  status: "active",
  modalities: { input: ["text"], output: ["text"] },
  capabilities: {},
  limits: { contextTokens: 1000, outputTokens: 100 },
  operational: { enabled: true },
};
const request: NormalizedRoutingRequest = {
  id: "r",
  messages: [{ role: "user", content: "hello" }],
  input: { modalities: ["text"] },
  output: {},
  constraints: {},
  detectedModalities: ["text"],
  estimatedInputTokens: 2,
};

describe("adapter contract", () => {
  it("maps messages/tools and normalizes usage without exposing credentials", async () => {
    let captured = "";
    const adapter = createOpenAICompatibleAdapter({
      endpoint: "https://example.test/v1",
      apiKey: "secret-value",
      fetchImpl: (async (_input, init) => {
        captured = String(init?.body);
        return new Response(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "ok" } }],
            usage: { prompt_tokens: 2, completion_tokens: 1 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch,
    });
    const response = await adapter.execute(
      { ...request, tools: [{ name: "lookup", parameters: { type: "object" } }] },
      model,
      { signal: new AbortController().signal, requestId: "r", attempt: 1, timeoutMs: 1000 },
    );
    expect(captured).toContain("api-model");
    expect(captured).toContain("lookup");
    expect(response.text).toBe("ok");
    expect(response.usage?.inputTokens).toBe(2);
    expect(JSON.stringify(response)).not.toContain("secret-value");
  });
});

describe("OpenAI-compatible transport contract", () => {
  function fixture(respond: () => Response) {
    const signal = new AbortController().signal;
    const context = { signal, requestId: request.id, attempt: 1, timeoutMs: 1000 };
    const adapter = createOpenAICompatibleAdapter({
      endpoint: "https://example.test/v1/",
      allowHosts: ["example.test"],
      fetchImpl: async (url, init) => {
        expect(String(url)).toBe("https://example.test/v1/chat/completions");
        expect(init?.method).toBe("POST");
        expect(init?.signal).toBe(signal);
        expect(JSON.parse(String(init?.body))).toMatchObject({
          model: model.apiModelId,
          messages: request.messages,
          stream: true,
        });
        return respond();
      },
    });
    return { adapter, context };
  }

  it("keeps a split UTF-8 delta and reads usage from a separate final frame", async () => {
    const bytes = new TextEncoder().encode(
      'data: {"choices":[{"delta":{"content":"🌍"}}]}\n\n' +
        'data: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":2}}\n\n' +
        "data: [DONE]\n\n",
    );
    const split = bytes.indexOf(0xf0) + 1;
    const { adapter, context } = fixture(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(bytes.slice(0, split));
              controller.enqueue(bytes.slice(split));
              controller.close();
            },
          }),
        ),
    );
    if (!adapter.stream) throw new Error("Missing stream support");
    const events = [];
    for await (const event of adapter.stream(request, model, context)) events.push(event);
    expect(events).toEqual([
      { type: "text-delta", text: "🌍" },
      { type: "usage", usage: { inputTokens: 7, outputTokens: 2 } },
    ]);
  });

  it.each([
    [401, "authentication", false],
    [408, "timeout", true],
    [429, "rate-limit", true],
    [503, "unavailable", true],
  ] as const)("normalizes HTTP %i before any stream output", async (status, code, retryable) => {
    const { adapter, context } = fixture(() =>
      Response.json(
        { error: { message: "Request declined" } },
        {
          status,
          headers: status === 429 ? { "retry-after": "3" } : {},
        },
      ),
    );
    if (!adapter.stream) throw new Error("Missing stream support");
    const first = adapter.stream(request, model, context)[Symbol.asyncIterator]().next();
    await expect(
      first.catch((error: unknown) => adapter.normalizeError(error)),
    ).resolves.toMatchObject({
      statusCode: status,
      code,
      retryable,
      fallbackEligible: retryable,
      ...(status === 429 ? { retryAfterMs: 3000 } : {}),
    });
  });
});
