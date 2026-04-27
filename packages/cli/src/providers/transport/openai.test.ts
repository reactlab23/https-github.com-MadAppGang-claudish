import { describe, expect, test } from "bun:test";
import type { RemoteProvider } from "../../handlers/shared/remote-provider-types.js";
import { OpenAICodexTransport, buildCodexCacheCompatHeaders } from "./openai-codex.js";
import { OpenAIProviderTransport } from "./openai.js";

const mockProvider: RemoteProvider = {
  name: "opencode-zen",
  displayName: "Zen",
  baseUrl: "https://opencode.ai/zen",
  apiPath: "/v1/chat/completions",
  transport: "openai",
};

describe("OpenAIProviderTransport 429 retry (#66)", () => {
  test("retries on 429 with exponential backoff", async () => {
    const transport = new OpenAIProviderTransport(mockProvider, "minimax-m2.5-free", "test-key");
    let callCount = 0;

    const response = await transport.enqueueRequest(() => {
      callCount++;
      if (callCount <= 2) {
        return Promise.resolve(new Response('{"error":"rate limited"}', { status: 429 }));
      }
      return Promise.resolve(new Response('{"ok":true}', { status: 200 }));
    });

    expect(response.status).toBe(200);
    expect(callCount).toBe(3); // 2 retries + 1 success
  }, 15000); // 2s + 4s backoff

  test("respects Retry-After header", async () => {
    const transport = new OpenAIProviderTransport(mockProvider, "minimax-m2.5-free", "test-key");
    let callCount = 0;
    const startTime = Date.now();

    const response = await transport.enqueueRequest(() => {
      callCount++;
      if (callCount === 1) {
        return Promise.resolve(
          new Response('{"error":"rate limited"}', {
            status: 429,
            headers: { "Retry-After": "1" },
          })
        );
      }
      return Promise.resolve(new Response('{"ok":true}', { status: 200 }));
    });

    const elapsed = Date.now() - startTime;
    expect(response.status).toBe(200);
    expect(callCount).toBe(2);
    expect(elapsed).toBeGreaterThanOrEqual(900); // ~1s Retry-After
  }, 10000);

  test("returns 429 response after max retries exhausted", async () => {
    const transport = new OpenAIProviderTransport(mockProvider, "minimax-m2.5-free", "test-key");
    let callCount = 0;

    const response = await transport.enqueueRequest(() => {
      callCount++;
      return Promise.resolve(new Response('{"error":"rate limited"}', { status: 429 }));
    });

    expect(response.status).toBe(429);
    expect(callCount).toBe(6); // 1 initial + 5 retries
  }, 120000);

  test("does not retry non-429 errors", async () => {
    const transport = new OpenAIProviderTransport(mockProvider, "minimax-m2.5-free", "test-key");
    let callCount = 0;

    const response = await transport.enqueueRequest(() => {
      callCount++;
      return Promise.resolve(new Response('{"error":"bad request"}', { status: 400 }));
    });

    expect(response.status).toBe(400);
    expect(callCount).toBe(1); // No retry
  });
});

describe("OpenAICodexTransport cache compatibility", () => {
  const codexProvider: RemoteProvider = {
    name: "openai-codex",
    displayName: "OpenAI Codex",
    baseUrl: "https://right.codes/codex",
    apiPath: "/v1/responses",
    transport: "openai",
  };

  test("adds a stable prompt_cache_key to cx Responses payloads", () => {
    const transport = new OpenAICodexTransport(codexProvider, "gpt-5.4-codex", "test-key");

    const first = transport.transformPayload({ model: "cx@gpt-5.4-codex", input: [] });
    const second = transport.transformPayload({ model: "cx@gpt-5.4-codex", input: [] });

    expect(first.prompt_cache_key).toBeString();
    expect(first.prompt_cache_key).toBe(second.prompt_cache_key);
    expect(first.prompt_cache_key).toStartWith("claudish_codex_");
  });

  test("builds Codex cache transport headers from the prompt cache key", () => {
    const headers = buildCodexCacheCompatHeaders("claudish_codex_test", "turn-1");

    expect(headers.session_id).toBe("claudish_codex_test");
    expect(headers["x-client-request-id"]).toBe("claudish_codex_test");
    expect(headers["x-codex-window-id"]).toBe("claudish_codex_test:0");
    expect(headers.originator).toBe("codex_exec");
    expect(headers["User-Agent"]).toContain("codex_exec/");

    const metadata = JSON.parse(headers["x-codex-turn-metadata"]);
    expect(metadata.session_id).toBe("claudish_codex_test");
    expect(metadata.turn_id).toBe("turn-1");
  });
});
