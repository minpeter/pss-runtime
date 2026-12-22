import { isRecord } from "../internal/guards";
import { compareToolNames } from "./tool-property-descriptors";

/** Portable tool-name contract accepted across OpenAI, Anthropic, DeepSeek, Gemini, and MCP. */
export const PORTABLE_TOOL_NAME_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

/** Default Codex host compaction threshold (bytes) above which schemas are silently degraded. */
export const DEFAULT_HOST_COMPACTION_BUDGET_BYTES = 5000;

/** Canonical closed empty-object schema for genuine no-argument tools (never add dummy fields). */
export const NO_ARG_TOOL_INPUT_SCHEMA = Object.freeze({
  additionalProperties: false,
  properties: Object.freeze({}),
  required: Object.freeze([] as readonly string[]),
  type: "object",
} as const);

export interface ToolDefinitionHashInput {
  readonly annotations?: unknown;
  readonly description?: string;
  readonly inputSchema?: unknown;
  readonly name: string;
  readonly outputSchema?: unknown;
  readonly title?: string;
}

function isUnsafeControlOrBidi(code: number): boolean {
  if (code <= 0x08 || code === 0x0b || code === 0x0c) {
    return true;
  }
  if ((code >= 0x0e && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)) {
    return true;
  }
  if (
    (code >= 0x20_0b && code <= 0x20_0f) ||
    (code >= 0x20_2a && code <= 0x20_2e) ||
    (code >= 0x20_60 && code <= 0x20_69)
  ) {
    return true;
  }
  return code === 0xfe_ff;
}

function skipAnsiEscape(text: string, index: number): number {
  const next = text.charCodeAt(index + 1);
  if (next === 0x5b) {
    let cursor = index + 2;
    while (cursor < text.length) {
      const ch = text.charCodeAt(cursor);
      cursor += 1;
      if (ch >= 0x40 && ch <= 0x7e) {
        return cursor;
      }
    }
    return cursor;
  }
  if (next === 0x5d) {
    let cursor = index + 2;
    while (cursor < text.length) {
      const ch = text.charCodeAt(cursor);
      if (ch === 0x07) {
        return cursor + 1;
      }
      if (ch === 0x1b && text.charCodeAt(cursor + 1) === 0x5c) {
        return cursor + 2;
      }
      cursor += 1;
    }
    return cursor;
  }
  return index + 1;
}

function stripUnsafeSequences(text: string): string {
  let out = "";
  let index = 0;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    if (code === 0x1b) {
      index = skipAnsiEscape(text, index);
      continue;
    }
    if (!isUnsafeControlOrBidi(code)) {
      out += text[index] ?? "";
    }
    index += 1;
  }
  return out;
}

export function noArgToolInputSchema(): {
  readonly additionalProperties: false;
  readonly properties: Record<string, never>;
  readonly required: readonly string[];
  readonly type: "object";
} {
  return {
    additionalProperties: false,
    properties: {},
    required: [],
    type: "object",
  };
}

export function isPortableToolName(name: string): boolean {
  return PORTABLE_TOOL_NAME_PATTERN.test(name);
}

/**
 * Normalizes a namespaced tool identifier (for example `catalog.search`) into a
 * portable identifier matching `^[a-zA-Z0-9_-]{1,64}$` (`catalog_search`).
 */
export function normalizePortableToolName(name: string): string {
  const replaced = name.trim().replace(/[^a-zA-Z0-9_-]+/g, "_");
  let start = 0;
  while (start < replaced.length && replaced.charCodeAt(start) === 0x5f) {
    start += 1;
  }
  let end = replaced.length;
  while (end > start && replaced.charCodeAt(end - 1) === 0x5f) {
    end -= 1;
  }
  return replaced.slice(start, end).slice(0, 64);
}

/**
 * Strips ANSI escape sequences, C0/C1 control characters, zero-width joiners,
 * and Unicode bidi override/isolate characters from untrusted text, then
 * truncates to `maxLength` code points (default 40 for echoed error inputs).
 */
export function sanitizeUntrustedToolText(
  text: string,
  maxLength = 40
): string {
  const stripped = stripUnsafeSequences(text).replace(/\s+/g, " ").trim();
  const limit = Math.max(0, Math.floor(maxLength));
  const codePoints = Array.from(stripped);
  if (codePoints.length <= limit) {
    return stripped;
  }
  if (limit <= 3) {
    return codePoints.slice(0, limit).join("");
  }
  return `${codePoints.slice(0, limit - 3).join("")}...`;
}

/**
 * Recursively sorts plain-object keys in deterministic UTF-16 code-unit order
 * so semantically equivalent JSON Schemas and payloads serialize identically
 * across runs and preserve provider prompt caches.
 */
export function canonicalizeJsonValue(
  value: unknown,
  seen = new WeakSet<object>()
): unknown {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return value;
  }
  if (typeof value !== "object") {
    return value;
  }
  if (seen.has(value)) {
    throw new TypeError("Cannot canonicalize cyclic JSON value.");
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => canonicalizeJsonValue(item, seen));
    }
    if (!isRecord(value)) {
      return value;
    }
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort(compareToolNames)) {
      const entry = value[key];
      if (entry !== undefined) {
        sorted[key] = canonicalizeJsonValue(entry, seen);
      }
    }
    return sorted;
  } finally {
    seen.delete(value);
  }
}

export function serializeCanonicalJson(value: unknown): string {
  const serialized = JSON.stringify(canonicalizeJsonValue(value));
  if (serialized === undefined) {
    throw new TypeError("Value is not JSON-serializable.");
  }
  return serialized;
}

export function canonicalJsonByteLength(value: unknown): number {
  return new TextEncoder().encode(serializeCanonicalJson(value)).byteLength;
}

/**
 * Computes a SHA-256 Trust-On-First-Use (TOFU) digest over the complete tool
 * definition (`name`, `title`, `description`, `inputSchema`, `outputSchema`,
 * and `annotations`) so any silent mutation — including annotation flips —
 * changes the pinned hash.
 */
export async function computeToolDefinitionHash(
  definition: ToolDefinitionHashInput
): Promise<string> {
  const canonicalPayload = serializeCanonicalJson({
    annotations: definition.annotations ?? null,
    description: definition.description ?? null,
    inputSchema: definition.inputSchema ?? null,
    name: definition.name,
    outputSchema: definition.outputSchema ?? null,
    title: definition.title ?? null,
  });
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonicalPayload)
  );
  return `sha256:${Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("")}`;
}
