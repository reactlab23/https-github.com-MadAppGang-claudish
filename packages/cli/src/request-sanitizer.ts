const ANTHROPIC_BILLING_HEADER = "x-anthropic-billing-header";

export function stripVolatileCacheBusters<T>(value: T): T {
  return sanitizeValue(value) as T;
}

function sanitizeValue(value: unknown): unknown {
  if (typeof value === "string") return sanitizeString(value);
  if (Array.isArray(value)) return value.map((item) => sanitizeValue(item));
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, nestedValue] of Object.entries(value)) {
      result[key] = sanitizeValue(nestedValue);
    }
    return result;
  }
  return value;
}

function sanitizeString(value: string): string {
  if (!value.toLowerCase().includes(ANTHROPIC_BILLING_HEADER)) return value;

  const hadTrailingSemicolon = value.trimEnd().endsWith(";");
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
