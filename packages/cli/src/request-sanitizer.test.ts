import { describe, expect, test } from "bun:test"; import { stripVolatileCacheBusters } from "./request-sanitizer.js"; describe("request sanitizer", () => {
  test("removes volatile cch fields and normalizes cc_version in system billing header text", () => {
    const original = {
      model: "claude-sonnet-4-5",
      system: [
        {
          type: "text",
          text: "x-anthropic-billing-header: cc_version=2.1.7; cch=random-cache-key; cc_entrypoint=claude-vscode; ",
        },
      ],
      messages: [
        {
          role: "user",
          content: "keep this prompt exactly",
        },
      ],
    }; const sanitized = stripVolatileCacheBusters(original); expect(sanitized).toEqual({
      model: "claude-sonnet-4-5",
      system: [
        {
          type: "text",
          text: "x-anthropic-billing-header: cc_version=2.1; cc_entrypoint=claude-vscode",
        },
      ],
      messages: [
        {
          role: "user",
          content: "keep this prompt exactly",
        },
      ],
    }); expect(original.system[0].text).toBe(
      "x-anthropic-billing-header: cc_version=2.1.7; cch=random-cache-key; cc_entrypoint=claude-vscode; "
    ); }); test("does not rewrite user message content that mentions the billing header", () => {
    const original = {
      system: [{ type: "text", text: "normal system prompt" }],
      messages: [
        {
          role: "user",
          content:
            "Please explain x-anthropic-billing-header: cc_version=2.1.7; cch=random-cache-key; in this debug trace.",
        },
      ],
    }; expect(stripVolatileCacheBusters(original)).toEqual(original); }); test("does not remove unrelated cch text outside Anthropic billing headers", () => {
    const original = {
      system: [{ type: "text", text: "normal system prompt" }],
      messages: [
        {
          role: "user",
          content: "Please explain why cch=some-value appears in this log.",
        },
      ],
    }; expect(stripVolatileCacheBusters(original)).toEqual(original); }); });