# Adding a provider

Start with the wire format. If the service accepts Chat Completions, reuse the compatible adapter. Keep the endpoint and key together in the application that constructs it. The endpoint is the API root, because the adapter appends `/chat/completions`.

```ts
import { createOpenAICompatibleAdapter } from "@llm-router/adapter-openai-compatible";

export function createExampleAdapter(apiKey: string) {
  return createOpenAICompatibleAdapter({
    id: "example-chat",
    endpoint: "https://example.test/v1",
    allowHosts: ["example.test"],
    apiKey,
  });
}
```

1. Register the returned adapter with the router. Set the provider definition's `adapter` to `example-chat` and point the model's `providerId` at the provider definition's `id`.
2. Set `apiModelId` to the name the upstream expects on the wire. The router's model `id` can differ. Source capabilities, limits, regions and prices before adding catalog entries.
3. For a different protocol implement [ProviderAdapter](../packages/core/src/types.ts). Validate the model in `validateModel`, map the normalized request in `execute` and forward `context.signal` to the transport. Return normalized text and usage. Document provider options and unsupported fields.
4. Implement `stream` only if supported. Decode bytes across chunk boundaries. Emit text deltas as they arrive and account for usage even when it arrives after the last text with empty choices. When usage is missing, leave the cost unknown.
5. Add an example and a changeset for a new adapter.

## Error handling

Throw transport errors and map them in `normalizeError`. Keep credentials out of error messages, logs and fixtures. The [compatible adapter](../packages/adapter-openai-compatible/src/index.ts) maps HTTP errors as follows.

| Status    | Code                            | Retryable and fallback eligible |
| --------- | ------------------------------- | ------------------------------- |
| 400       | `invalid-request`               | No                              |
| 401 / 403 | `authentication` / `permission` | No                              |
| 408       | `timeout`                       | Yes                             |
| 429       | `rate-limit`                    | Yes                             |
| 5xx       | `unavailable`                   | Yes                             |

Preserve the status and convert a numeric Retry-After from seconds to milliseconds. Eligibility lets the router decide what to do. Do not replay a partially consumed stream in the adapter.

## Check the contract offline

Run `pnpm exec vitest run tests/adapters.test.ts` at the workspace root. Copy the [fixture](../tests/adapters.test.ts) and substitute your adapter and simulated responses. It uses injected fetch and requires no provider account.

- Verify the final URL, upstream model, messages, tools, cancellation signal and normalized usage.
- Split a multibyte character between chunks. Verify one intact delta followed by a separate usage event.
- Reject a request before any output. Check that 401 stops and that 429 with a three-second delay reports `retryAfterMs: 3000`. Also exercise timeout, cancellation and redaction for your transport.

Run `pnpm typecheck` and `pnpm test` before opening the PR.
