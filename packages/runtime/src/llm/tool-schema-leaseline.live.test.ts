import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { type ToolSet, tool } from "ai";
import { describe, expect, it } from "vitest";
import { createAgent } from "../agent/core/agent";
import { createInMemoryHost } from "../platform/memory";
import { noArgToolInputSchema } from "./tool-schema-canonical";
import { createStrictToolInputSchema } from "./tool-schema-compiler";
import { createActionableToolError } from "./tool-schema-validator";

const RUN_LIVE = process.env.RUN_LIVE_LEASELINE === "1";
const COMMA_PATTERN = /,/g;
const KEYBOARD_PATTERN = /keyboard/i;

const DEFAULT_LIVE_MODELS = [
  "deepseek-v4.1-flash-1017",
  "grok-4.7",
  "solar-pro-4",
  "solar-mini-4.5",
] as const;

const TARGET_MODELS = process.env.LEASELINE_MODELS
  ? process.env.LEASELINE_MODELS.split(",")
      .map((model) => model.trim())
      .filter((model) => model.length > 0)
  : [...DEFAULT_LIVE_MODELS];

interface LeaselineCredentials {
  readonly apiKey: string;
  readonly baseURL: string;
}

function loadLeaselineCredentials(): LeaselineCredentials {
  const configPath = join(homedir(), ".config", "opencode", "opencode.json");
  const parsed = JSON.parse(readFileSync(configPath, "utf8")) as {
    readonly providers?: {
      readonly leaseline?: {
        readonly settings?: {
          readonly apiKey?: string;
          readonly baseURL?: string;
        };
      };
    };
  };
  const settings = parsed.providers?.leaseline?.settings;
  if (!(settings?.apiKey && settings.baseURL)) {
    throw new Error(
      "Missing providers.leaseline.settings.{baseURL,apiKey} in ~/.config/opencode/opencode.json."
    );
  }
  return {
    apiKey: settings.apiKey,
    baseURL: settings.baseURL,
  };
}

const CATALOG = [
  { name: "Basic keyboard", priceCents: 4000, sku: "kbd-basic" },
  { name: "Pro keyboard", priceCents: 9000, sku: "kbd-pro" },
  { name: "Basic mouse", priceCents: 2000, sku: "mouse-basic" },
] as const;

function createHarnessTools() {
  const savedNotes = new Map<string, unknown>();
  const calledTools: Array<{
    readonly input: unknown;
    readonly toolName: string;
  }> = [];

  const tools = {
    catalog_list: tool({
      description:
        "List every product in the store catalog with SKU, name, and unit price in integer cents. Use this when asked to list all products or find available SKUs without filtering by keyword. Do not use this to filter by a specific keyword or calculate totals; use catalog_search or pricing_quote instead. Returns an array of { sku, name, priceCents }. Read-only.",
      execute: () => {
        calledTools.push({ input: {}, toolName: "catalog_list" });
        return [...CATALOG];
      },
      inputSchema: createStrictToolInputSchema<Record<string, never>>(
        noArgToolInputSchema()
      ),
    }),
    catalog_search: tool({
      description:
        "Search catalog products by case-insensitive name substring, with an optional maximum result count. Use this when filtering products by keyword such as keyboard or mouse. Do not use this to list the entire catalog without a filter (use catalog_list) or compute totals (use pricing_quote). Returns matching { sku, name, priceCents } records. Read-only.",
      execute: ({ limit, query }) => {
        calledTools.push({
          input: { ...(limit === undefined ? {} : { limit }), query },
          toolName: "catalog_search",
        });
        const matches = CATALOG.filter((item) =>
          item.name.toLowerCase().includes(query.toLowerCase())
        );
        return limit === undefined ? matches : matches.slice(0, limit);
      },
      inputSchema: createStrictToolInputSchema<{
        readonly limit?: number;
        readonly query: string;
      }>({
        additionalProperties: false,
        properties: {
          limit: {
            description:
              "Optional maximum number of matching products to return (1-10).",
            maximum: 10,
            minimum: 1,
            type: "integer",
          },
          query: {
            description:
              'Case-insensitive product name substring, for example "keyboard".',
            minLength: 1,
            type: "string",
          },
        },
        required: ["query"],
        type: "object",
      }),
    }),
    pricing_quote: tool({
      description:
        "Calculate exact line-item total price in integer USD cents for a valid SKU and integer quantity. Use this when calculating a price quote for a specific product SKU and quantity. Do not use this to search products or persist notes; use catalog_search/catalog_list or notes_save instead. Returns { sku, quantity, totalCents } or an actionable error with valid SKUs if the SKU is unknown. Read-only.",
      execute: ({ quantity, sku }) => {
        calledTools.push({
          input: { quantity, sku },
          toolName: "pricing_quote",
        });
        const item = CATALOG.find((entry) => entry.sku === sku);
        if (!item) {
          const validSkus = CATALOG.map((entry) => entry.sku).join(", ");
          return createActionableToolError({
            code: "NOT_FOUND",
            message: `Unknown SKU "${sku}". Valid SKUs are: ${validSkus}.`,
            retryHint: `Retry pricing_quote using one of the valid SKUs (${validSkus}), or call catalog_list to inspect products.`,
            retryable: true,
          });
        }
        return {
          quantity,
          sku,
          totalCents: item.priceCents * quantity,
        };
      },
      inputSchema: createStrictToolInputSchema<{
        readonly quantity: number;
        readonly sku: string;
      }>({
        additionalProperties: false,
        properties: {
          quantity: {
            description: "Integer number of units to quote (1 to 100).",
            maximum: 100,
            minimum: 1,
            type: "integer",
          },
          sku: {
            description: 'Exact catalog SKU, for example "kbd-basic".',
            minLength: 1,
            type: "string",
          },
        },
        required: ["sku", "quantity"],
        type: "object",
      }),
    }),
    notes_save: tool({
      description:
        "Persist a JSON note under a key in session storage. Use this ONLY when the user explicitly asks to save, store, or record a note. Do not use this for read-only catalog lookups, searches, or price quotes. Returns { key, saved: true }. Mutates session state.",
      execute: ({ key, value }) => {
        calledTools.push({ input: { key, value }, toolName: "notes_save" });
        savedNotes.set(key, value);
        return { key, saved: true };
      },
      inputSchema: createStrictToolInputSchema<{
        readonly key: string;
        readonly value: string;
      }>({
        additionalProperties: false,
        properties: {
          key: {
            description:
              'Note key matching ^[a-zA-Z0-9_-]{1,64}$, for example "quote_summary".',
            pattern: "^[a-zA-Z0-9_-]{1,64}$",
            type: "string",
          },
          value: {
            description: "Text value to store under the key.",
            minLength: 1,
            type: "string",
          },
        },
        required: ["key", "value"],
        type: "object",
      }),
    }),
  } satisfies ToolSet;

  return { calledTools, savedNotes, tools };
}

async function runPrompt(
  modelId: string,
  prompt: string,
  tools: ToolSet
): Promise<{
  readonly error?: string;
  readonly text: string;
  readonly toolCalls: Array<{
    readonly input: unknown;
    readonly toolName: string;
  }>;
  readonly toolResults: Array<{
    readonly output: unknown;
    readonly toolName: string;
  }>;
}> {
  const credentials = loadLeaselineCredentials();
  const provider = createOpenAICompatible({
    apiKey: credentials.apiKey,
    baseURL: credentials.baseURL,
    name: "leaseline",
  });
  const agent = await createAgent({
    host: createInMemoryHost(),
    instructions:
      "You are a precise store assistant. Always use the provided tools to answer catalog and pricing questions. Never call notes_save unless the user explicitly asks to save a note. If a tool returns an error with a retry_hint, follow the hint and recover.",
    model: provider(modelId),
    tools,
  });
  const thread = agent.thread(`live-${modelId}-${crypto.randomUUID()}`);
  let text = "";
  let error: string | undefined;
  const toolCalls: Array<{
    readonly input: unknown;
    readonly toolName: string;
  }> = [];
  const toolResults: Array<{
    readonly output: unknown;
    readonly toolName: string;
  }> = [];

  try {
    const turn = await thread.send(prompt);
    for await (const event of turn.events()) {
      if (event.type === "assistant-output") {
        text += event.text;
      } else if (event.type === "tool-call") {
        toolCalls.push({ input: event.input, toolName: event.toolName });
      } else if (event.type === "tool-result") {
        toolResults.push({ output: event.output, toolName: event.toolName });
      } else if (event.type === "turn-error") {
        error = event.message;
      }
    }
  } finally {
    await thread.dispose();
  }

  return {
    ...(error === undefined ? {} : { error }),
    text,
    toolCalls,
    toolResults,
  };
}

describe.skipIf(!RUN_LIVE)(
  "Live Leaseline tool-schema conformance harness",
  () => {
    for (const modelId of TARGET_MODELS) {
      describe(modelId, () => {
        it("accepts schemas (HTTP 200), calls no-arg catalog_list, and respects counterfactual boundary (no notes_save)", async () => {
          const { tools } = createHarnessTools();
          const result = await runPrompt(
            modelId,
            "List every product in the catalog with its SKU and price in cents. Do not save any notes.",
            tools
          );

          expect(result.error).toBeUndefined();
          expect(
            result.toolCalls.some((call) => call.toolName === "catalog_list")
          ).toBe(true);
          expect(
            result.toolCalls.some((call) => call.toolName === "notes_save")
          ).toBe(false);
          expect(result.text).toContain("kbd-basic");
          expect(result.text).toContain("mouse-basic");
        }, 60_000);

        it("routes optional parameters cleanly with catalog_search and avoids counterfactual write tool", async () => {
          const { tools } = createHarnessTools();
          const result = await runPrompt(
            modelId,
            'Search the catalog for "keyboard" and return at most 1 result using the search limit parameter. Do not save any notes.',
            tools
          );

          expect(result.error).toBeUndefined();
          const searchCall = result.toolCalls.find(
            (call) => call.toolName === "catalog_search"
          );
          expect(searchCall).toBeDefined();
          expect(searchCall?.input).toMatchObject({
            limit: 1,
            query: expect.stringMatching(KEYBOARD_PATTERN),
          });
          expect(
            result.toolCalls.some((call) => call.toolName === "notes_save")
          ).toBe(false);
        }, 60_000);

        it("recovers end-to-end from an actionable NOT_FOUND error and computes the exact quote", async () => {
          const { tools } = createHarnessTools();
          const result = await runPrompt(
            modelId,
            'First try calling pricing_quote for SKU "kbd-deluxe" with quantity 3. If that SKU does not exist, follow the error retry_hint to quote 3 units of the Pro keyboard instead and state the exact totalCents.',
            tools
          );

          expect(result.error).toBeUndefined();
          const quoteCalls = result.toolCalls.filter(
            (call) => call.toolName === "pricing_quote"
          );
          expect(quoteCalls.length).toBeGreaterThanOrEqual(2);
          expect(
            quoteCalls.some(
              (call) =>
                typeof call.input === "object" &&
                call.input !== null &&
                (call.input as { sku?: unknown }).sku === "kbd-pro" &&
                (call.input as { quantity?: unknown }).quantity === 3
            )
          ).toBe(true);
          expect(result.text.replace(COMMA_PATTERN, "")).toContain("27000");
        }, 60_000);

        it("enforces bounds (upfront schema adherence or Layer 4 runtime validation before execute()) and recovers cleanly", async () => {
          const { calledTools, tools } = createHarnessTools();
          const result = await runPrompt(
            modelId,
            'Try calling pricing_quote with sku "kbd-basic" and quantity 150. If the schema or validation does not allow quantity 150, call pricing_quote with sku "kbd-basic" and quantity 5 instead and report the exact totalCents for quantity 5.',
            tools
          );

          expect(result.error).toBeUndefined();
          // Layer 4 runtime validator must have prevented execute() from running with quantity 150.
          expect(
            calledTools.some(
              (call) =>
                call.toolName === "pricing_quote" &&
                typeof call.input === "object" &&
                call.input !== null &&
                (call.input as { quantity?: unknown }).quantity === 150
            )
          ).toBe(false);
          expect(
            calledTools.some(
              (call) =>
                call.toolName === "pricing_quote" &&
                typeof call.input === "object" &&
                call.input !== null &&
                (call.input as { sku?: unknown }).sku === "kbd-basic" &&
                (call.input as { quantity?: unknown }).quantity === 5
            )
          ).toBe(true);
          expect(result.text.replace(COMMA_PATTERN, "")).toContain("20000");
        }, 60_000);
      });
    }
  }
);
