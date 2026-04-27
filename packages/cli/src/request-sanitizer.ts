const ANTHROPIC_BILLING_HEADER = "x-anthropic-billing-header";

type RequestWithSystem = {
  system?: unknown;
};

type TextBlock = {
  type: "text";
  text: string;
};

export function stripVolatileCacheBusters<T>(value: T): T {
  if (!value || typeof value !== "object") return value;

  const request = value as RequestWithSystem;
  if (!Array.isArray(request.system)) return value;

  let changed = false;
  const system = request.system.map((block) => {
    if (!isTextBlock(block)) return block;
    const sanitizedText = sanitizeString(block.text);
    if (sanitizedText === block.text) return block;
    changed = true;
    return { ...block, text: sanitizedText };
  });

  if (!changed) return value;
  return { ...(value as Record<string, unknown>), system } as T;
}

function isTextBlock(value: unknown): value is TextBlock {
  return !!value && typeof value === "object" && (value as TextBlock).type === "text" && typeof (value as TextBlock).text === "string";
}

function sanitizeString(value: string): string {
  if (!value.toLowerCase().includes(ANTHROPIC_BILLING_HEADER)) return value;

  const hadTrailingSemicolon = value.trimEnd().endsWith("; ");
  const parts = value
    .split("; ")
    .map((part) => part.trim())
    .map((part) => normalizeCcVersion(part))
    .filter((part) => part.length > 0 && !/^cch\s*=/.test(part));

  if (parts.length === 0) return "";
  return hadTrailingSemicolon ? `${parts.join("; ")}; ` : parts.join("; ");
}

function normalizeCcVersion(part: string): string {
  return part.replace(/\bcc_version\s*=\s*(\d+\.\d+)(?:\.[^; \s]+)*/i, "cc_version=$1");
}
