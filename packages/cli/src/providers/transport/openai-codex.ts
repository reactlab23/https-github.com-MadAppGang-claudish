/**
 * OpenAI Codex ProviderTransport
 *
 * Extends OpenAI transport with OAuth token support for ChatGPT Plus/Pro subscriptions.
 *
 * On each request, checks for OAuth credentials (~/.claudish/codex-oauth.json).
 * If found, uses the OAuth access_token + ChatGPT-Account-ID header.
 * Falls back to API key (OPENAI_CODEX_API_KEY) if no OAuth credentials.
 *
 * IMPORTANT: When using OAuth tokens, requests go to chatgpt.com/backend-api, NOT api.openai.com
 * The OAuth token only works with ChatGPT's internal API.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { normalizeCodexModel } from "../../adapters/codex-api-format.js";
import { CodexOAuth } from "../../auth/codex-oauth.js";
import type { RemoteProvider } from "../../handlers/shared/remote-provider-types.js";
import { log } from "../../logger.js";
import { OpenAIProviderTransport } from "./openai.js";

type CodexResponsesPayload = Record<string, unknown> & {
  model?: string;
  prompt_cache_key?: string;
};

const CODEX_CACHE_COMPAT_USER_AGENT =
  "codex_exec/0.120.0 (Ubuntu 22.4.0; x86_64) gnome-terminal (codex_exec; 0.120.0)";

export function buildCodexCacheCompatHeaders(
  promptCacheKey: string,
  turnId: string
): Record<string, string> {
  const sessionToken = String(promptCacheKey || "").trim();
  const metadata = {
    session_id: sessionToken,
    turn_id: String(turnId || "").trim() || `${sessionToken}_turn`,
    sandbox: "none",
  };

  return {
    "User-Agent": CODEX_CACHE_COMPAT_USER_AGENT,
    originator: "codex_exec",
    session_id: sessionToken,
    "x-client-request-id": sessionToken,
    "x-codex-window-id": `${sessionToken}:0`,
    "x-codex-turn-metadata": JSON.stringify(metadata),
  };
}

function buildStablePromptCacheKey(baseUrl: string, modelName: string): string {
  const source = [baseUrl, normalizeCodexModel(modelName), process.cwd()].join("\n");
  const digest = createHash("sha256").update(source).digest("hex").slice(0, 32);
  return `claudish_codex_${digest}`;
}

function buildOAuthHeaders(token: string, accountId?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "OpenAI-Beta": "responses=experimental",
    originator: "codex_cli_rs",
    accept: "text/event-stream",
  };
  if (accountId) {
    headers["chatgpt-account-id"] = accountId;
    // Add conversation/session headers for stateless operation
    headers["x-conversation-id"] = "claudish-session";
    headers["x-session-id"] = "claudish-session";
  }
  return headers;
}

/** Base URL for ChatGPT Codex backend API (used with OAuth tokens) */
const CHATGPT_API_URL = "https://chatgpt.com/backend-api/codex";

export class OpenAICodexTransport extends OpenAIProviderTransport {
  private promptCacheKey: string;
  private turnCounter = 0;

  constructor(provider: RemoteProvider, modelName: string, apiKey: string) {
    super(provider, modelName, apiKey);
    this.promptCacheKey = buildStablePromptCacheKey(provider.baseUrl, modelName);
  }

  override async getHeaders(): Promise<Record<string, string>> {
    const oauthHeaders = await this.tryOAuthHeaders();
    const cacheHeaders = buildCodexCacheCompatHeaders(this.promptCacheKey, this.nextTurnId());
    if (oauthHeaders) return { ...oauthHeaders, ...cacheHeaders };
    // Fall back to API key auth
    return { ...(await super.getHeaders()), ...cacheHeaders };
  }

  /**
   * Override endpoint to use ChatGPT API when OAuth credentials exist.
   * OAuth tokens only work with chatgpt.com/backend-api, not api.openai.com.
   * API keys use the standard OpenAI API endpoint.
   */
  getEndpoint(): string {
    // Check if OAuth credentials exist (synchronous check)
    const credPath = join(homedir(), ".claudish", "codex-oauth.json");
    if (existsSync(credPath)) {
      try {
        const creds = JSON.parse(readFileSync(credPath, "utf-8"));
        if (creds.access_token && creds.refresh_token) {
          // OAuth tokens work with chatgpt.com/backend-api
          return `${CHATGPT_API_URL}/responses`;
        }
      } catch {
        // Fall through to API key
      }
    }
    // API keys use the standard OpenAI API endpoint
    return `${this.provider.baseUrl}${this.provider.apiPath}`;
  }

  /**
   * Attempt to load OAuth credentials and return headers.
   * Returns null if no valid OAuth credentials are available.
   */
  private async tryOAuthHeaders(): Promise<Record<string, string> | null> {
    const credPath = join(homedir(), ".claudish", "codex-oauth.json");
    if (!existsSync(credPath)) return null;

    try {
      const creds = JSON.parse(readFileSync(credPath, "utf-8"));
      if (!creds.access_token || !creds.refresh_token) return null;

      // Check if token needs refresh
      const buffer = 5 * 60 * 1000;
      if (creds.expires_at && Date.now() > creds.expires_at - buffer) {
        const oauth = CodexOAuth.getInstance();
        const token = await oauth.getAccessToken();
        log("[OpenAI Codex] Using refreshed OAuth token");
        return buildOAuthHeaders(token, oauth.getAccountId());
      }

      // Token still valid
      log("[OpenAI Codex] Using OAuth token (subscription)");
      return buildOAuthHeaders(creds.access_token, creds.account_id);
    } catch (e) {
      log(`[OpenAI Codex] OAuth credential read failed: ${e}, falling back to API key`);
      return null;
    }
  }

  /**
   * Transform the request payload to normalize the model name for ChatGPT backend.
   * The ChatGPT backend doesn't recognize OpenAI model names like "gpt-4.5" -
   * it only knows ChatGPT-specific model names like "gpt-5.1", "gpt-5.2-codex", etc.
   */
  transformPayload(payload: CodexResponsesPayload): CodexResponsesPayload {
    log(`[OpenAI Codex] transformPayload called - payload.model: "${payload?.model}"`);
    let transformedPayload = payload;
    if (payload?.model) {
      const normalized = normalizeCodexModel(payload.model);
      if (normalized !== payload.model) {
        log(`[OpenAI Codex] Normalized model: ${payload.model} → ${normalized}`);
        transformedPayload = { ...payload, model: normalized };
      }
    }
    // Add Codex-specific fields that the opencode reference implementation uses
    // store: false = stateless operation (required by ChatGPT backend for Codex)
    // include: reasoning.encrypted_content = for reasoning continuity across turns
    return {
      ...transformedPayload,
      prompt_cache_key: transformedPayload.prompt_cache_key || this.promptCacheKey,
      store: false,
      include: ["reasoning.encrypted_content"],
    };
  }

  private nextTurnId(): string {
    this.turnCounter += 1;
    return `${this.promptCacheKey}_turn_${this.turnCounter}`;
  }
}
