import { z } from "zod";

const catalog = [
  { sku: "kbd-basic", name: "Basic keyboard", priceCents: 4000 },
  { sku: "kbd-pro", name: "Pro keyboard", priceCents: 9000 },
  { sku: "mouse-basic", name: "Basic mouse", priceCents: 2000 },
] as const;

export type KernelToolErrorCode = "NOT_FOUND" | "VALIDATION_ERROR";

export interface KernelToolErrorPayload {
  readonly error: {
    readonly code: KernelToolErrorCode;
    readonly message: string;
    readonly retry_hint: string;
    readonly retryable: boolean;
  };
  readonly success: false;
}

const listInput = z.object({}).strict();
const queryInput = z
  .object({
    query: z
      .string()
      .min(1)
      .max(100)
      .describe(
        'Case-insensitive product name substring to search for, for example "keyboard".'
      ),
  })
  .strict();
const quoteInput = z
  .object({
    sku: z
      .string()
      .min(1)
      .max(64)
      .describe(
        'Exact product SKU returned by catalog_list or catalog_search, for example "kbd-basic".'
      ),
    quantity: z
      .number()
      .int()
      .min(1)
      .max(100)
      .describe("Integer unit count to quote, between 1 and 100 inclusive."),
  })
  .strict();
const noteKey = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{1,64}$/)
  .describe(
    'Stable alphanumeric note identifier matching ^[a-zA-Z0-9_-]{1,64}$, for example "recommendation".'
  );
const saveInput = z
  .object({
    key: noteKey,
    value: z
      .json()
      .describe("JSON-serializable value to persist under the given note key."),
  })
  .strict();
const getInput = z.object({ key: noteKey }).strict();

function compareKeys(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

function canonicalizeJson(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJson(item));
  }
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort(
    compareKeys
  )) {
    const entry = (value as Record<string, unknown>)[key];
    if (entry !== undefined) {
      sorted[key] = canonicalizeJson(entry);
    }
  }
  return sorted;
}

function buildCanonicalInputSchema(schema: z.ZodType): Record<string, unknown> {
  const raw = z.toJSONSchema(schema, {
    io: "input",
    target: "draft-2020-12",
  }) as {
    properties?: unknown;
    required?: unknown;
    type?: unknown;
    [key: string]: unknown;
  };
  // Normalize genuine no-arg object roots so `required: []` is always explicit.
  const properties = raw.properties;
  if (
    raw.type === "object" &&
    typeof properties === "object" &&
    properties !== null &&
    Object.keys(properties).length === 0 &&
    raw.required === undefined
  ) {
    raw.required = [];
  }
  return canonicalizeJson(raw) as Record<string, unknown>;
}

function isDisallowedEchoChar(codePoint: number): boolean {
  return (
    codePoint < 0x20 ||
    (codePoint >= 0x7f && codePoint <= 0x9f) ||
    (codePoint >= 0x20_0b && codePoint <= 0x20_0f) ||
    (codePoint >= 0x20_2a && codePoint <= 0x20_2e) ||
    (codePoint >= 0x20_60 && codePoint <= 0x20_69) ||
    codePoint === 0xfe_ff
  );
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

function sanitizeEcho(text: string, maxLength = 40): string {
  const safeChars: string[] = [];
  let index = 0;
  while (index < text.length) {
    const cp = text.codePointAt(index) ?? 0;
    const step = cp > 0xff_ff ? 2 : 1;
    if (cp === 0x1b) {
      index = skipAnsiEscape(text, index);
      continue;
    }
    const ch = text.slice(index, index + step);
    if (ch === "\t" || ch === "\n" || ch === "\r") {
      safeChars.push(" ");
    } else if (!isDisallowedEchoChar(cp)) {
      safeChars.push(ch);
    }
    index += step;
  }
  const cleaned = safeChars.join("").replace(/\s+/g, " ").trim();
  const codePoints = Array.from(cleaned);
  if (codePoints.length <= maxLength) {
    return cleaned;
  }
  return `${codePoints.slice(0, maxLength - 3).join("")}...`;
}

const catalogListSchema = buildCanonicalInputSchema(listInput);
const catalogSearchSchema = buildCanonicalInputSchema(queryInput);
const pricingQuoteSchema = buildCanonicalInputSchema(quoteInput);
const notesSaveSchema = buildCanonicalInputSchema(saveInput);
const notesGetSchema = buildCanonicalInputSchema(getInput);

export const toolDefinitions = [
  {
    name: "catalog_list",
    guestPath: "catalog.list",
    description:
      "List every product in the demo catalog with its SKU, display name, and unit price in integer cents. Use this when the caller wants to browse all available products or discover valid SKUs without a keyword filter. Do not use this when filtering by a specific product name; use catalog_search instead. Returns an array of { sku, name, priceCents } records. Read-only; returns the session's durable catalog snapshot.",
    inputSchema: catalogListSchema,
    input: catalogListSchema,
  },
  {
    name: "catalog_search",
    guestPath: "catalog.search",
    description:
      "Search demo catalog products by case-insensitive name substring. Use this before pricing_quote when you need to resolve a product name to its exact SKU. Do not use this to calculate totals or browse without a keyword; use pricing_quote for totals and catalog_list for the full catalog. Returns matching { sku, name, priceCents } records where priceCents is integer USD cents. Read-only lookup against durable session storage.",
    inputSchema: catalogSearchSchema,
    input: catalogSearchSchema,
  },
  {
    name: "pricing_quote",
    guestPath: "pricing.quote",
    description:
      "Calculate the total price in integer cents for a single product SKU and integer quantity. Use this when computing a line-item quote after resolving a valid SKU. Do not use this to search products by keyword; use catalog_search or catalog_list first. Returns { sku, quantity, totalCents } where totalCents is an exact integer in USD cents. Rejects unknown SKUs and non-integer or out-of-range quantities.",
    inputSchema: pricingQuoteSchema,
    input: pricingQuoteSchema,
  },
  {
    name: "notes_save",
    guestPath: "notes.save",
    description:
      "Save or overwrite a JSON-serializable note under a stable key in durable session storage. Use this when persisting computed results or recommendations across kernel resets. Do not use this to read an existing note; use notes_get instead. Returns { key, value } confirming the stored record. Mutates durable session storage and overwrites any prior value at the same key.",
    inputSchema: notesSaveSchema,
    input: notesSaveSchema,
  },
  {
    name: "notes_get",
    guestPath: "notes.get",
    description:
      "Retrieve a previously saved JSON note by its exact key from durable session storage. Use this to inspect persisted values across cells or after a kernel heap reset. Do not use this to write or update notes; use notes_save instead. Returns the stored JSON value, or null when no note exists for that key. Read-only lookup scoped to the current session.",
    inputSchema: notesGetSchema,
    input: notesGetSchema,
  },
] as const;

type PortableKernelToolName = (typeof toolDefinitions)[number]["name"];

const TOOL_NAME_ALIASES: Readonly<Record<string, PortableKernelToolName>> = {
  catalog_list: "catalog_list",
  "catalog.list": "catalog_list",
  catalog_search: "catalog_search",
  "catalog.search": "catalog_search",
  pricing_quote: "pricing_quote",
  "pricing.quote": "pricing_quote",
  notes_save: "notes_save",
  "notes.save": "notes_save",
  notes_get: "notes_get",
  "notes.get": "notes_get",
};

function resolveKernelToolName(
  name: string
): PortableKernelToolName | undefined {
  return Object.hasOwn(TOOL_NAME_ALIASES, name)
    ? TOOL_NAME_ALIASES[name]
    : undefined;
}

export class ToolError extends Error {
  readonly code: KernelToolErrorCode;
  override readonly name = "ToolError";
  readonly retryHint: string;
  readonly retryable: boolean;

  constructor(options: {
    readonly code: KernelToolErrorCode;
    readonly message: string;
    readonly retryHint: string;
    readonly retryable: boolean;
  }) {
    super(options.message);
    this.code = options.code;
    this.retryHint = options.retryHint;
    this.retryable = options.retryable;
  }

  toPayload(): KernelToolErrorPayload {
    return {
      success: false,
      error: {
        code: this.code,
        message: this.message,
        retryable: this.retryable,
        retry_hint: this.retryHint,
      },
    };
  }
}

function parseToolInput<T>(
  toolName: PortableKernelToolName,
  schema: z.ZodType<T>,
  args: unknown
): T {
  const parsed = schema.safeParse(args);
  if (parsed.success) {
    return parsed.data;
  }
  const summary = parsed.error.issues
    .slice(0, 3)
    .map((issue) => {
      const path =
        issue.path.length === 0
          ? "$"
          : `$.${issue.path
              .map((segment) => sanitizeEcho(String(segment), 40))
              .join(".")}`;
      return `${path}: ${sanitizeEcho(issue.message, 80)}`;
    })
    .join("; ");
  throw new ToolError({
    code: "VALIDATION_ERROR",
    message: `Invalid arguments for ${toolName}: ${summary}.`,
    retryable: true,
    retryHint: `Correct the arguments for ${toolName} to match its inputSchema and retry.`,
  });
}

export async function invokeTool(
  storage: DurableObjectStorage,
  name: string,
  args: unknown,
  signal: AbortSignal
): Promise<unknown> {
  signal.throwIfAborted();
  const canonicalName = resolveKernelToolName(name);
  switch (canonicalName) {
    case "catalog_list": {
      parseToolInput("catalog_list", listInput, args === undefined ? {} : args);
      const products =
        (await storage.get<typeof catalog>("catalog")) ?? catalog;
      signal.throwIfAborted();
      await storage.put("catalog", products);
      return [...products];
    }
    case "catalog_search": {
      const { query } = parseToolInput("catalog_search", queryInput, args);
      const products =
        (await storage.get<typeof catalog>("catalog")) ?? catalog;
      signal.throwIfAborted();
      await storage.put("catalog", products);
      return products.filter((product) =>
        product.name.toLowerCase().includes(query.toLowerCase())
      );
    }
    case "pricing_quote": {
      const { sku, quantity } = parseToolInput(
        "pricing_quote",
        quoteInput,
        args
      );
      const products =
        (await storage.get<typeof catalog>("catalog")) ?? catalog;
      signal.throwIfAborted();
      const product = products.find((entry) => entry.sku === sku);
      if (!product) {
        const availableSkus = products.map((entry) => entry.sku).join(", ");
        throw new ToolError({
          code: "NOT_FOUND",
          message: `Unknown SKU "${sanitizeEcho(sku)}". Valid SKUs: ${availableSkus}.`,
          retryable: true,
          retryHint: `Call catalog_search or catalog_list to confirm a valid SKU (available: ${availableSkus}), then retry pricing_quote.`,
        });
      }
      return { sku, quantity, totalCents: product.priceCents * quantity };
    }
    case "notes_save": {
      const { key, value } = parseToolInput("notes_save", saveInput, args);
      await storage.put(`note:${key}`, value);
      return { key, value };
    }
    case "notes_get": {
      const { key } = parseToolInput("notes_get", getInput, args);
      return (await storage.get(`note:${key}`)) ?? null;
    }
    default: {
      const validNames = toolDefinitions.map((tool) => tool.name).join(", ");
      throw new ToolError({
        code: "NOT_FOUND",
        message: `Unknown tool "${sanitizeEcho(name)}".`,
        retryable: true,
        retryHint: `Use one of the registered tools: ${validNames}.`,
      });
    }
  }
}
