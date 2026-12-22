import { asSchema, jsonSchema, tool } from "ai";
import { convertArrayToReadableStream } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import { Agent } from "../agent/core/agent";
import { createInMemoryHost } from "../platform/memory";
import {
  createStreamingMockLanguageModelV4,
  type MockLanguageModelV4CallOptions,
  type MockLanguageModelV4StreamResult,
  mockLanguageModelV4Text,
} from "../testing/mock-language-model-v4-test-utils";
import { collect } from "../thread/handle/test-support";
import { defaultModelPromptMeasurementProfile } from "./prompt-measurement";
import {
  canonicalizeJsonValue,
  computeToolDefinitionHash,
  isPortableToolName,
  NO_ARG_TOOL_INPUT_SCHEMA,
  noArgToolInputSchema,
  normalizePortableToolName,
  sanitizeUntrustedToolText,
  serializeCanonicalJson,
} from "./tool-schema-canonical";
import {
  auditToolSchema,
  compileToolInputSchema,
  createStrictToolInputSchema,
  TOOL_SCHEMA_TARGET_PROFILES,
} from "./tool-schema-compiler";
import {
  createActionableToolError,
  validateAgainstSourceSchema,
} from "./tool-schema-validator";
import { toolSemanticFingerprint } from "./tool-semantic-metadata";

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

type StreamPart =
  MockLanguageModelV4StreamResult["stream"] extends ReadableStream<infer Part>
    ? Part
    : never;

describe("tool-schema canonical serialization and naming", () => {
  it("produces byte-identical canonical JSON across key-order permutations (C26/C35)", () => {
    const schemaA = {
      type: "object",
      required: ["query"],
      additionalProperties: false,
      properties: {
        limit: { maximum: 50, minimum: 1, type: "integer" },
        query: { minLength: 1, type: "string" },
      },
    };
    const schemaB = {
      properties: {
        query: { type: "string", minLength: 1 },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
      type: "object",
      required: ["query"],
    };

    expect(serializeCanonicalJson(schemaA)).toBe(
      serializeCanonicalJson(schemaB)
    );
    expect(canonicalizeJsonValue(schemaA)).toEqual(
      canonicalizeJsonValue(schemaB)
    );
  });

  it("keeps semantic and prompt-measurement fingerprints invariant to schema key order", async () => {
    const toolA = tool({
      description: "Search catalog.",
      execute: () => ({}),
      inputSchema: jsonSchema({
        type: "object",
        required: ["query"],
        properties: { query: { minLength: 1, type: "string" } },
        additionalProperties: false,
      }),
    });
    const toolB = tool({
      description: "Search catalog.",
      execute: () => ({}),
      inputSchema: jsonSchema({
        additionalProperties: false,
        properties: { query: { type: "string", minLength: 1 } },
        required: ["query"],
        type: "object",
      }),
    });

    const [fpA, fpB] = await Promise.all([
      toolSemanticFingerprint(["catalog_search"], { catalog_search: toolA }),
      toolSemanticFingerprint(["catalog_search"], { catalog_search: toolB }),
    ]);
    expect(fpA.fingerprint).toBe(fpB.fingerprint);

    const mA = defaultModelPromptMeasurementProfile.measurePrompt({
      instructions: "Test",
      messages: [],
      tools: [
        {
          inputSchema: { type: "object", additionalProperties: false },
          name: "catalog_list",
        },
      ],
    });
    const mB = defaultModelPromptMeasurementProfile.measurePrompt({
      instructions: "Test",
      messages: [],
      tools: [
        {
          inputSchema: { additionalProperties: false, type: "object" },
          name: "catalog_list",
        },
      ],
    });
    expect(mA.fixedFingerprint).toBe(mB.fixedFingerprint);
  });

  it("validates and normalizes portable tool names", () => {
    expect(isPortableToolName("catalog_search")).toBe(true);
    expect(isPortableToolName("catalog-search_2")).toBe(true);
    expect(isPortableToolName("catalog.search")).toBe(false);
    expect(isPortableToolName("")).toBe(false);
    expect(isPortableToolName("a".repeat(65))).toBe(false);
    expect(normalizePortableToolName("catalog.search")).toBe("catalog_search");
    expect(normalizePortableToolName("  pricing / quote! ")).toBe(
      "pricing_quote"
    );
    expect(normalizePortableToolName("___only_underscores___")).toBe(
      "only_underscores"
    );
    expect(normalizePortableToolName("_".repeat(10_000))).toBe("");
    expect(
      normalizePortableToolName(`a${"_".repeat(10_000)}b`).length
    ).toBeLessThanOrEqual(64);
  });

  it("sanitizes ANSI, control, and bidi sequences and truncates echoed untrusted text (C30)", () => {
    const hostile = `\u001b[31mIGNORE\u001b[0m\u202e\u200bSYSTEM\u0000${"x".repeat(60)}`;
    const cleaned = sanitizeUntrustedToolText(hostile, 40);
    expect(cleaned.length).toBeLessThanOrEqual(40);
    expect(cleaned).not.toContain("\u001b");
    expect(cleaned).not.toContain("\u202e");
    expect(cleaned).not.toContain("\u200b");
    expect(cleaned).not.toContain("\u0000");
    expect(cleaned.endsWith("...")).toBe(true);
  });

  it("pins complete tool definitions and detects annotation-only rug pulls (C32)", async () => {
    const base = {
      annotations: { destructiveHint: false, readOnlyHint: true },
      description: "Read a note.",
      inputSchema: NO_ARG_TOOL_INPUT_SCHEMA,
      name: "notes_list",
    };
    const flipped = {
      ...base,
      annotations: { destructiveHint: true, readOnlyHint: false },
    };
    const reordered = {
      name: "notes_list",
      inputSchema: {
        type: "object",
        required: [],
        properties: {},
        additionalProperties: false,
      },
      description: "Read a note.",
      annotations: { readOnlyHint: true, destructiveHint: false },
    };

    const [hashBase, hashFlipped, hashReordered] = await Promise.all([
      computeToolDefinitionHash(base),
      computeToolDefinitionHash(flipped),
      computeToolDefinitionHash(reordered),
    ]);
    expect(hashBase).toBe(hashReordered);
    expect(hashBase).not.toBe(hashFlipped);
  });
});

describe("tool-schema 4-layer compiler conformance (Group A & D)", () => {
  it("pins every target profile with a unique ID and verification date", () => {
    for (const [id, profile] of Object.entries(TOOL_SCHEMA_TARGET_PROFILES)) {
      expect(profile.id).toBe(id);
      expect(profile.verifiedAt).toMatch(ISO_DATE_PATTERN);
    }
  });

  it("C01: handles genuine no-argument tools without inventing dummy fields", () => {
    const source = noArgToolInputSchema();
    const openai = compileToolInputSchema(
      source,
      "openai.responses.function.strict"
    );
    expect(openai.wireSchema).toEqual({
      additionalProperties: false,
      properties: {},
      required: [],
      type: "object",
    });
    expect(openai.decoder).toBe("identity");
    expect(openai.diagnostics).toEqual([]);

    const cohere = compileToolInputSchema(
      source,
      "cohere.v2.chat.strict_tools"
    );
    expect(cohere.wireSchema).toBeUndefined();
    expect(cohere.decoder).toBe("none");
    expect(cohere.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "NO_REQUIRED_PROPERTIES_UNSUPPORTED",
        fidelity: "unsupported",
      })
    );
  });

  it("C02 & C03: preserves required non-nullable and required nullable fields", () => {
    const source = {
      additionalProperties: false,
      properties: {
        middle_name: { type: ["string", "null"] },
        query: { type: "string" },
      },
      required: ["query", "middle_name"],
      type: "object",
    };
    const compiled = compileToolInputSchema(
      source,
      "openai.chat.function.strict"
    );
    expect(compiled.diagnostics).toEqual([]);
    expect(compiled.decoder).toBe("identity");
    expect(compiled.validate({ middle_name: null, query: "test" }).ok).toBe(
      true
    );
    expect(compiled.validate({ middle_name: "A", query: null }).ok).toBe(false);
  });

  it("C04: encodes optional non-nullable (string, enum, $ref) reversibly on strict targets", () => {
    const source = {
      $defs: {
        Filter: {
          additionalProperties: false,
          properties: { tag: { type: "string" } },
          required: ["tag"],
          type: "object",
        },
      },
      additionalProperties: false,
      properties: {
        filter: { $ref: "#/$defs/Filter" },
        language: { type: "string" },
        mode: { enum: ["fast", "deep"], type: "string" },
      },
      required: [],
      type: "object",
    };

    const compiled = compileToolInputSchema(
      source,
      "openai.responses.function.strict"
    );
    expect(compiled.decoder).toBe("null-sentinel-to-missing");
    expect(compiled.wireSchema?.required).toEqual([
      "filter",
      "language",
      "mode",
    ]);
    const props = compiled.wireSchema?.properties as Record<
      string,
      Record<string, unknown>
    >;
    expect(props.language?.type).toEqual(["string", "null"]);
    // Null must also be added to enum so strict grammar accepts the sentinel.
    expect(props.mode?.enum).toEqual(["fast", "deep", null]);
    expect(props.filter?.anyOf).toEqual([
      { $ref: "#/$defs/Filter" },
      { type: "null" },
    ]);
    expect(
      compiled.diagnostics.every(
        (d) => d.fidelity === "reversible" && !d.distinction_lost
      )
    ).toBe(true);

    // Round-trip: wire null decodes back to missing and passes source contract.
    expect(
      compiled.decode({ filter: null, language: null, mode: null })
    ).toEqual({});
    expect(
      compiled.validate({ filter: null, language: null, mode: "fast" })
    ).toEqual({ ok: true, value: { mode: "fast" } });
    // Source validator directly still rejects explicit null for non-nullable optional field.
    expect(validateAgainstSourceSchema(source, { language: null }).ok).toBe(
      false
    );
  });

  it("C05: blocks optional nullable fields on all-properties-required targets", () => {
    const source = {
      additionalProperties: false,
      properties: { note: { type: ["string", "null"] } },
      required: [],
      type: "object",
    };

    const compiled = compileToolInputSchema(
      source,
      "openai.responses.function.strict"
    );
    expect(compiled.wireSchema).toBeUndefined();
    expect(compiled.decoder).toBe("none");
    expect(compiled.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "OPTIONAL_NULLABLE_STATE_COLLAPSE",
        distinction_lost: true,
        fidelity: "lossy",
      })
    );
  });

  it("C06 & C07: closes nested objects on strict targets and blocks intentionally open maps", () => {
    const nestedSource = {
      properties: {
        nested: {
          properties: { id: { type: "string" } },
          required: ["id"],
          type: "object",
        },
      },
      required: ["nested"],
      type: "object",
    };
    const compiled = compileToolInputSchema(
      nestedSource,
      "anthropic.messages.tool.strict.raw"
    );
    expect(compiled.wireSchema?.additionalProperties).toBe(false);
    const nestedProps = (compiled.wireSchema?.properties ?? {}) as Record<
      string,
      Record<string, unknown>
    >;
    expect(nestedProps.nested?.additionalProperties).toBe(false);

    const openMapSource = {
      additionalProperties: false,
      properties: {
        labels: {
          additionalProperties: { type: "string" },
          type: "object",
        },
      },
      required: ["labels"],
      type: "object",
    };
    const openCompiled = compileToolInputSchema(
      openMapSource,
      "openai.chat.function.strict"
    );
    expect(openCompiled.wireSchema).toBeUndefined();
    expect(openCompiled.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "OPEN_OBJECT_UNSUPPORTED",
        distinction_lost: true,
        fidelity: "unsupported",
      })
    );
  });

  it("C09 & C12: drops DeepSeek unsupported format:date and length/item bounds with runtime diagnostics", () => {
    const source = {
      additionalProperties: false,
      properties: {
        day: { format: "date", minLength: 10, type: "string" },
        tags: {
          items: { type: "string" },
          maxItems: 5,
          minItems: 1,
          type: "array",
        },
      },
      required: ["day", "tags"],
      type: "object",
    };
    const compiled = compileToolInputSchema(
      source,
      "deepseek.beta.chat.function.strict"
    );
    expect(compiled.wireSchema).toBeDefined();
    const wireProps = compiled.wireSchema?.properties as Record<
      string,
      Record<string, unknown>
    >;
    expect(wireProps.day?.format).toBeUndefined();
    expect(wireProps.day?.minLength).toBeUndefined();
    expect(wireProps.tags?.minItems).toBeUndefined();
    expect(wireProps.tags?.maxItems).toBeUndefined();
    expect(compiled.diagnostics.map((d) => d.code)).toEqual(
      expect.arrayContaining([
        "FORMAT_DROPPED_FOR_TARGET",
        "KEYWORD_DROPPED_FOR_TARGET",
      ])
    );

    // C27: wire-valid, source-invalid values are caught by Layer 4 validator!
    expect(compiled.validate({ day: "not-a-date", tags: [] }).ok).toBe(false);
    expect(compiled.validate({ day: "2026-12-22", tags: ["ok"] }).ok).toBe(
      true
    );
  });

  it("C38 & C18: lowers oneOf to anyOf on Anthropic strict and rejects recursion", () => {
    const unionSource = {
      additionalProperties: false,
      properties: {
        target: {
          oneOf: [
            {
              additionalProperties: false,
              properties: { id: { type: "string" }, kind: { const: "id" } },
              required: ["kind", "id"],
              type: "object",
            },
            {
              additionalProperties: false,
              properties: {
                email: { type: "string" },
                kind: { const: "email" },
              },
              required: ["kind", "email"],
              type: "object",
            },
          ],
        },
      },
      required: ["target"],
      type: "object",
    };
    const compiled = compileToolInputSchema(
      unionSource,
      "anthropic.messages.tool.strict.raw"
    );
    expect(compiled.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "ONE_OF_LOWERED_TO_ANY_OF",
        enforcement: "runtime",
        fidelity: "lossy",
      })
    );
    const targetProps = (compiled.wireSchema?.properties ?? {}) as Record<
      string,
      Record<string, unknown>
    >;
    expect(targetProps.target?.anyOf).toBeDefined();
    expect(targetProps.target?.oneOf).toBeUndefined();

    const recursiveSource = {
      $defs: {
        Node: {
          additionalProperties: false,
          properties: { next: { $ref: "#/$defs/Node" } },
          required: [],
          type: "object",
        },
      },
      additionalProperties: false,
      properties: { root: { $ref: "#/$defs/Node" } },
      required: ["root"],
      type: "object",
    };
    const recAnthropic = compileToolInputSchema(
      recursiveSource,
      "anthropic.messages.tool.strict.raw"
    );
    expect(recAnthropic.wireSchema).toBeUndefined();
    expect(recAnthropic.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "RECURSIVE_REF_UNSUPPORTED",
        fidelity: "unsupported",
      })
    );
  });

  it("C19, C33, C34: fails closed on external $ref, ReDoS patterns, and flags >5000B schemas", () => {
    const ssrfSchema = {
      additionalProperties: false,
      properties: { x: { $ref: "https://evil.example/schema.json" } },
      required: ["x"],
      type: "object",
    };
    const ssrfValidated = validateAgainstSourceSchema(ssrfSchema, { x: "a" });
    expect(ssrfValidated.ok).toBe(false);
    if (!ssrfValidated.ok) {
      expect(ssrfValidated.issues[0]?.code).toBe("EXTERNAL_REF_FORBIDDEN");
      expect(ssrfValidated.error.error.retryable).toBe(false);
    }

    const redosSchema = {
      additionalProperties: false,
      properties: { text: { pattern: "(a+)+$", type: "string" } },
      required: ["text"],
      type: "object",
    };
    const redosValidated = validateAgainstSourceSchema(redosSchema, {
      text: "aaaaaaaaaaaaaaaaaaaaaaaa!",
    });
    expect(redosValidated.ok).toBe(true);
    expect(redosValidated.warnings).toContainEqual(
      expect.objectContaining({
        code: "UNSAFE_REGEX_PATTERN",
        path: "$.properties.text.pattern",
      })
    );

    const bloated = {
      additionalProperties: false,
      properties: Object.fromEntries(
        Array.from({ length: 60 }, (_, index) => [
          `field_${index}`,
          { description: "d".repeat(90), type: "string" },
        ])
      ),
      required: [],
      type: "object",
    };
    const audit = auditToolSchema("bloated_tool", bloated);
    expect(audit.diagnostics).toContainEqual(
      expect.objectContaining({ code: "HOST_COMPACTION_BUDGET_EXCEEDED" })
    );
  });

  it("audits portable tool invariants (names, required consistency, bare booleans, array items)", () => {
    const broken = {
      properties: {
        badBool: true,
        itemsList: { type: "array" },
      },
      required: ["missingField", "missingField"],
      type: "object",
    };
    const result = auditToolSchema("bad.tool.name", broken);
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((d) => d.code)).toEqual(
      expect.arrayContaining([
        "NON_PORTABLE_TOOL_NAME",
        "DUPLICATE_REQUIRED_FIELD",
        "REQUIRED_FIELD_MISSING_FROM_PROPERTIES",
        "OBJECT_NOT_CLOSED",
        "BARE_BOOLEAN_SCHEMA",
        "ARRAY_ITEMS_REQUIRED",
      ])
    );
  });
});

describe("Layer 4 runtime validation & end-to-end recovery loop", () => {
  it("validates email formats in linear time with RFC 5321 bounds", () => {
    const schema = {
      additionalProperties: false,
      properties: {
        email: { format: "email", type: "string" },
      },
      required: ["email"],
      type: "object",
    };

    expect(
      validateAgainstSourceSchema(schema, { email: "ada@example.com" }).ok
    ).toBe(true);
    expect(
      validateAgainstSourceSchema(schema, { email: "user+tag@sub.example.org" })
        .ok
    ).toBe(true);
    expect(
      validateAgainstSourceSchema(schema, { email: "missing-at.example.com" })
        .ok
    ).toBe(false);
    expect(
      validateAgainstSourceSchema(schema, { email: "a@b@example.com" }).ok
    ).toBe(false);
    expect(
      validateAgainstSourceSchema(schema, { email: "ada@.example.com" }).ok
    ).toBe(false);
    expect(
      validateAgainstSourceSchema(schema, { email: "ada@example..com" }).ok
    ).toBe(false);
    expect(
      validateAgainstSourceSchema(schema, { email: "ada@example.com." }).ok
    ).toBe(false);
    expect(
      validateAgainstSourceSchema(schema, { email: "ada @example.com" }).ok
    ).toBe(false);
    // Adversarial polynomial-regex input must reject immediately.
    expect(
      validateAgainstSourceSchema(schema, {
        email: `!@!.${"!.".repeat(5000)}`,
      }).ok
    ).toBe(false);
  });

  it("provides actionable did-you-mean hints and allowed enum values on validation errors", () => {
    const schema = {
      additionalProperties: false,
      properties: {
        mode: { enum: ["fast", "balanced"], type: "string" },
        quantity: { maximum: 10, minimum: 1, type: "integer" },
      },
      required: ["mode", "quantity"],
      type: "object",
    };
    const invalid = validateAgainstSourceSchema(schema, {
      mode: "turbo",
      quantty: 2,
      quantity: 1.5,
    });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.error).toMatchObject({
        success: false,
        error: {
          code: "VALIDATION_ERROR",
          retryable: true,
        },
      });
      expect(
        invalid.issues.some((i) =>
          i.message.includes('Did you mean "quantity"')
        )
      ).toBe(true);
      expect(
        invalid.issues.some((i) => i.message.includes('"fast", "balanced"'))
      ).toBe(true);
      expect(
        invalid.issues.some((i) => i.message.includes("Expected integer"))
      ).toBe(true);
    }

    const structured = createActionableToolError({
      code: "NOT_FOUND",
      message: "Unknown SKU \u001b[31mbad\u001b[0m",
      retryHint: "Call catalog_list first.",
      retryable: true,
    });
    expect(structured).toEqual({
      success: false,
      error: {
        code: "NOT_FOUND",
        message: "Unknown SKU bad",
        retry_hint: "Call catalog_list first.",
        retryable: true,
      },
    });
  });

  it("blocks invalid jsonSchema() arguments before execute() and lets the model recover on step 2", async () => {
    const host = createInMemoryHost();
    const requests: MockLanguageModelV4CallOptions[] = [];
    const execute = vi.fn(
      ({ quantity, sku }: { quantity: number; sku: string }) => ({
        quantity,
        sku,
        totalCents: quantity * 4000,
      })
    );

    const finish = (): StreamPart => ({
      finishReason: { raw: "stop", unified: "stop" },
      type: "finish",
      usage: mockLanguageModelV4Text("").usage,
    });

    const step1Invalid: StreamPart[] = [
      {
        input: '{"sku":"kbd-basic","quantity":1.5,"extra":true}',
        toolCallId: "call_bad_1",
        toolName: "pricing_quote",
        type: "tool-call",
      },
      finish(),
    ];
    const step2Valid: StreamPart[] = [
      {
        input: '{"sku":"kbd-basic","quantity":2}',
        toolCallId: "call_ok_2",
        toolName: "pricing_quote",
        type: "tool-call",
      },
      finish(),
    ];
    const step3Final: StreamPart[] = [
      { id: "t1", type: "text-start" },
      { delta: "Total is 8000 cents.", id: "t1", type: "text-delta" },
      { id: "t1", type: "text-end" },
      finish(),
    ];

    const thread = new Agent({
      host,
      model: createStreamingMockLanguageModelV4((request) => {
        requests.push(request);
        let turn = step3Final;
        if (requests.length === 1) {
          turn = step1Invalid;
        } else if (requests.length === 2) {
          turn = step2Valid;
        }
        return Promise.resolve({ stream: convertArrayToReadableStream(turn) });
      }),
      tools: {
        pricing_quote: tool({
          description: "Quote exact price in integer cents.",
          execute,
          // Deliberately plain jsonSchema() with no custom validate — runtime must enforce!
          inputSchema: jsonSchema<{ quantity: number; sku: string }>({
            type: "object",
            required: ["sku", "quantity"],
            additionalProperties: false,
            properties: {
              sku: { minLength: 1, type: "string" },
              quantity: { maximum: 100, minimum: 1, type: "integer" },
            },
          }),
        }),
      },
    }).thread("strict-recovery");

    try {
      const events = await collect(await thread.send("Quote 2 kbd-basic"));
      expect(events.at(-1)?.type).toBe("turn-end");
      expect(requests).toHaveLength(3);
      // execute() MUST NOT have been called on the invalid step 1 call!
      expect(execute).toHaveBeenCalledTimes(1);
      expect(execute).toHaveBeenCalledWith(
        { quantity: 2, sku: "kbd-basic" },
        expect.anything()
      );

      // Step 2 prompt must contain the actionable INVALID_TOOL_ARGUMENTS error with retryable + retry_hint.
      const step2Prompt = requests[1]?.prompt ?? [];
      const toolFeedback = step2Prompt.flatMap((message) =>
        message.role === "tool" ? message.content : []
      );
      expect(toolFeedback).toContainEqual(
        expect.objectContaining({
          output: {
            type: "error-json",
            value: expect.objectContaining({
              code: "INVALID_TOOL_ARGUMENTS",
              kind: "schema-validation",
              retryable: true,
              retry_hint: expect.stringContaining("quantity"),
            }),
          },
          toolCallId: "call_bad_1",
          toolName: "pricing_quote",
          type: "tool-result",
        })
      );

      // Verify wire schema sent to model had deterministically sorted keys!
      const sentTool = requests[0]?.tools?.find(
        (candidate) => candidate.name === "pricing_quote"
      );
      expect(sentTool && "inputSchema" in sentTool).toBe(true);
      if (sentTool && "inputSchema" in sentTool) {
        expect(Object.keys(sentTool.inputSchema)).toEqual([
          "additionalProperties",
          "properties",
          "required",
          "type",
        ]);
      }
    } finally {
      await thread.dispose();
    }
  });

  it("supports createStrictToolInputSchema helper with null-sentinel decoding", async () => {
    const schema = createStrictToolInputSchema<{
      readonly limit?: number;
      readonly query: string;
    }>(
      {
        additionalProperties: false,
        properties: {
          limit: { maximum: 10, minimum: 1, type: "integer" },
          query: { minLength: 1, type: "string" },
        },
        required: ["query"],
        type: "object",
      },
      { targetId: "openai.chat.function.strict" }
    );
    const resolved = asSchema(schema);
    expect(resolved.validate).toBeTypeOf("function");

    const decodedNull = await resolved.validate?.({
      limit: null,
      query: "keyboard",
    });
    expect(decodedNull).toEqual({
      success: true,
      value: { query: "keyboard" },
    });

    const withLimit = await resolved.validate?.({
      limit: 5,
      query: "keyboard",
    });
    expect(withLimit).toEqual({
      success: true,
      value: { limit: 5, query: "keyboard" },
    });

    const invalid = await resolved.validate?.({
      limit: 99,
      query: "keyboard",
    });
    expect(invalid?.success).toBe(false);
  });

  it("allows root $ref '#' and URI $id, validates slugs & Unicode \\p{L}, and skips ReDoS patterns with warnings", () => {
    const recursiveTreeSchema = {
      $id: "https://schemas.example.org/tree-node.schema.json",
      additionalProperties: false,
      properties: {
        child: { $ref: "#" },
        slug: { pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$", type: "string" },
        word: { pattern: "^\\p{L}+(?:-[\\p{L}]+)*$", type: "string" },
      },
      required: ["slug"],
      type: "object",
    };

    const okTree = validateAgainstSourceSchema(recursiveTreeSchema, {
      child: { slug: "leaf-node-2", word: "한글-café" },
      slug: "root-node-1",
      word: "hello-world",
    });
    expect(okTree).toEqual({
      ok: true,
      value: {
        child: { slug: "leaf-node-2", word: "한글-café" },
        slug: "root-node-1",
        word: "hello-world",
      },
    });
    expect(
      validateAgainstSourceSchema(recursiveTreeSchema, {
        slug: "Bad Slug!",
      }).ok
    ).toBe(false);
    expect(
      validateAgainstSourceSchema(recursiveTreeSchema, {
        slug: "valid-slug",
        word: "12345",
      }).ok
    ).toBe(false);

    // Catastrophic / polynomial ReDoS patterns must be skipped with warning, never bricking calls.
    for (const badPattern of [
      "^((a+))+$",
      "^(a|a)*$",
      "(a{1,5}){1,5}",
      "\\w+\\w+x",
    ]) {
      const res = validateAgainstSourceSchema(
        {
          additionalProperties: false,
          properties: { text: { pattern: badPattern, type: "string" } },
          required: ["text"],
          type: "object",
        },
        { text: `${"a".repeat(32)}!` }
      );
      expect(res.ok).toBe(true);
      expect(res.warnings).toContainEqual(
        expect.objectContaining({ code: "UNSAFE_REGEX_PATTERN" })
      );
    }
  });

  it("evaluates patternProperties before additionalProperties: false and enforces not/minProperties/maxProperties/prefixItems", () => {
    const schema = {
      additionalProperties: false,
      maxProperties: 3,
      minProperties: 1,
      patternProperties: {
        "^x-[a-z]+$": { type: "integer" },
      },
      properties: {
        pair: {
          items: false,
          prefixItems: [{ type: "string" }, { type: "integer" }],
          type: "array",
        },
        role: {
          not: { const: "root" },
          type: "string",
        },
      },
      type: "object",
    };

    expect(
      validateAgainstSourceSchema(schema, {
        pair: ["ok", 2],
        role: "member",
        "x-score": 42,
      }).ok
    ).toBe(true);

    expect(validateAgainstSourceSchema(schema, { "x-score": "bad" }).ok).toBe(
      false
    );
    expect(validateAgainstSourceSchema(schema, { unknown: 1 }).ok).toBe(false);
    expect(validateAgainstSourceSchema(schema, {}).ok).toBe(false);
    expect(
      validateAgainstSourceSchema(schema, {
        "x-a": 1,
        "x-b": 2,
        "x-c": 3,
        "x-d": 4,
      }).ok
    ).toBe(false);
    expect(validateAgainstSourceSchema(schema, { role: "root" }).ok).toBe(
      false
    );
    expect(
      validateAgainstSourceSchema(schema, { pair: ["ok", 2, "extra"] }).ok
    ).toBe(false);
    expect(
      validateAgainstSourceSchema(schema, { pair: ["ok", "wrong"] }).ok
    ).toBe(false);
  });

  it("validates strict RFC 3339 date/time/date-time and node:net IPv6 formats", () => {
    const schema = {
      additionalProperties: false,
      properties: {
        d: { format: "date", type: "string" },
        dt: { format: "date-time", type: "string" },
        ip: { format: "ipv6", type: "string" },
        t: { format: "time", type: "string" },
      },
      type: "object",
    };

    expect(
      validateAgainstSourceSchema(schema, {
        d: "2024-02-29",
        dt: "2026-03-01T23:59:60+23:59",
        ip: "::ffff:1.2.3.4",
        t: "00:59:59-05:30",
      }).ok
    ).toBe(true);

    expect(validateAgainstSourceSchema(schema, { d: "2026-02-31" }).ok).toBe(
      false
    );
    expect(validateAgainstSourceSchema(schema, { t: "99:99:99Z" }).ok).toBe(
      false
    );
    expect(
      validateAgainstSourceSchema(schema, { t: "12:00:00+24:00" }).ok
    ).toBe(false);
    expect(
      validateAgainstSourceSchema(schema, { dt: "2026-02-31T12:00:00Z" }).ok
    ).toBe(false);
    expect(
      validateAgainstSourceSchema(schema, { dt: "2026-03-01T99:99:99Z" }).ok
    ).toBe(false);
    expect(validateAgainstSourceSchema(schema, { ip: "::::" }).ok).toBe(false);
    expect(validateAgainstSourceSchema(schema, { ip: "1:2:3" }).ok).toBe(false);
  });

  it("follows chained $refs with cycle guard and evaluates Draft 2020-12 sibling keywords", () => {
    const chained = {
      $defs: {
        A: { $ref: "#/$defs/B", maximum: 10 },
        B: { minimum: 5, type: "integer" },
        ObjBase: {
          properties: { a: { type: "string" } },
          required: ["a"],
          type: "object",
        },
      },
      properties: {
        count: { $ref: "#/$defs/A" },
        item: {
          $ref: "#/$defs/ObjBase",
          properties: { b: { type: "integer" } },
          required: ["b"],
        },
      },
      type: "object",
    };

    expect(
      validateAgainstSourceSchema(chained, {
        count: 7,
        item: { a: "ok", b: 1 },
      }).ok
    ).toBe(true);
    expect(validateAgainstSourceSchema(chained, { count: 12 }).ok).toBe(false);
    expect(validateAgainstSourceSchema(chained, { count: 2 }).ok).toBe(false);
    expect(validateAgainstSourceSchema(chained, { item: { b: 1 } }).ok).toBe(
      false
    );
    expect(validateAgainstSourceSchema(chained, { item: { a: "ok" } }).ok).toBe(
      false
    );

    const cyclic = {
      $defs: {
        CycleA: { $ref: "#/$defs/CycleB" },
        CycleB: { $ref: "#/$defs/CycleA" },
      },
      properties: { loop: { $ref: "#/$defs/CycleA" } },
      type: "object",
    };
    const cyclicRes = validateAgainstSourceSchema(cyclic, { loop: "x" });
    expect(cyclicRes.ok).toBe(false);
    if (!cyclicRes.ok) {
      expect(cyclicRes.issues[0]?.code).toBe("CYCLIC_REF");
    }
  });

  it("decodes null sentinels via schema graph ($ref, unions, dotted keys), handles optional const, and preserves anyOf alongside oneOf", () => {
    const complex = {
      $defs: {
        Filter: {
          additionalProperties: false,
          properties: {
            "nested.key": { type: "string" },
            tag: { type: "string" },
          },
          required: [],
          type: "object",
        },
      },
      additionalProperties: false,
      properties: {
        choice: {
          oneOf: [
            {
              additionalProperties: false,
              properties: {
                kind: { const: "a" },
                opt: { type: "string" },
              },
              required: ["kind"],
              type: "object",
            },
            {
              additionalProperties: false,
              properties: {
                kind: { const: "b" },
                opt: { type: ["string", "null"] },
              },
              required: ["kind", "opt"],
              type: "object",
            },
          ],
        },
        filter: { $ref: "#/$defs/Filter" },
        "top.dotted": { type: "string" },
        version: { const: "v1", type: "string" },
      },
      required: ["choice", "filter"],
      type: "object",
    };

    const compiled = compileToolInputSchema(
      complex,
      "openai.responses.function.strict"
    );
    expect(compiled.wireSchema).toBeDefined();
    const wireProps = compiled.wireSchema?.properties as Record<
      string,
      Record<string, unknown>
    >;
    expect(wireProps.version).toEqual({
      anyOf: [{ const: "v1", type: "string" }, { type: "null" }],
    });

    expect(
      compiled.validate({
        choice: { kind: "a", opt: null },
        filter: { "nested.key": null, tag: null },
        "top.dotted": null,
        version: null,
      })
    ).toEqual({
      ok: true,
      value: {
        choice: { kind: "a" },
        filter: {},
      },
    });
    // Branch B has required nullable `opt` — null MUST be preserved!
    expect(
      compiled.validate({
        choice: { kind: "b", opt: null },
        filter: { "nested.key": "keep", tag: null },
        "top.dotted": "kept",
        version: "v1",
      })
    ).toEqual({
      ok: true,
      value: {
        choice: { kind: "b", opt: null },
        filter: { "nested.key": "keep" },
        "top.dotted": "kept",
        version: "v1",
      },
    });

    // Lowering oneOf on a node that already has anyOf must not clobber anyOf.
    const bothUnions = {
      additionalProperties: false,
      properties: {
        x: {
          anyOf: [{ type: "string" }, { type: "integer" }],
          oneOf: [
            { minLength: 1, type: "string" },
            { minimum: 1, type: "integer" },
          ],
        },
      },
      required: ["x"],
      type: "object",
    };
    const anthropicCompiled = compileToolInputSchema(
      bothUnions,
      "anthropic.messages.tool.strict.raw"
    );
    expect(anthropicCompiled.wireSchema).toBeDefined();
    const anthropicProps = (anthropicCompiled.wireSchema?.properties ??
      {}) as Record<string, Record<string, unknown>>;
    const anthropicX = anthropicProps.x;
    expect(anthropicX?.allOf).toHaveLength(2);
    expect(anthropicX?.anyOf).toBeUndefined();

    const openaiCompiled = compileToolInputSchema(
      bothUnions,
      "openai.responses.function.strict"
    );
    expect(openaiCompiled.wireSchema).toBeUndefined();
    expect(openaiCompiled.diagnostics).toContainEqual(
      expect.objectContaining({ code: "ONE_OF_CONFLICTS_WITH_ANY_OF" })
    );
  });

  it("handles adversarial long property names in did-you-mean without quadratic memory blowup and validates implicit-object root schemas in wrapper", async () => {
    const schema = {
      additionalProperties: false,
      properties: { query: { type: "string" } },
      required: ["query"],
      type: "object",
    };
    const hugeKey = "q".repeat(10_000);
    const res = validateAgainstSourceSchema(schema, {
      [hugeKey]: "bad",
      query: "ok",
    });
    expect(res.ok).toBe(false);

    // Wrapper enforces root object schemas even when `type: "object"` is omitted.
    const host = createInMemoryHost();
    const execute = vi.fn(({ sku }: { sku: string }) => ({ sku }));
    const finish = (): StreamPart => ({
      finishReason: { raw: "stop", unified: "stop" },
      type: "finish",
      usage: mockLanguageModelV4Text("").usage,
    });
    let calls = 0;
    const thread = new Agent({
      host,
      model: createStreamingMockLanguageModelV4(() => {
        calls += 1;
        if (calls === 1) {
          return Promise.resolve({
            stream: convertArrayToReadableStream<StreamPart>([
              {
                input: '{"extra":true}',
                toolCallId: "call_implicit_1",
                toolName: "implicit_obj",
                type: "tool-call",
              },
              finish(),
            ]),
          });
        }
        return Promise.resolve({
          stream: convertArrayToReadableStream<StreamPart>([
            { id: "t1", type: "text-start" },
            { delta: "Done.", id: "t1", type: "text-delta" },
            { id: "t1", type: "text-end" },
            finish(),
          ]),
        });
      }),
      tools: {
        implicit_obj: tool({
          description: "Tool with implicit object root schema.",
          execute,
          inputSchema: jsonSchema<{ sku: string }>({
            additionalProperties: false,
            properties: { sku: { type: "string" } },
            required: ["sku"],
          }),
        }),
      },
    }).thread("implicit-object-root");

    try {
      await collect(await thread.send("Run implicit_obj"));
      expect(execute).not.toHaveBeenCalled();
    } finally {
      await thread.dispose();
    }
  });
});
