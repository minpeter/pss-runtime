import { type FlexibleSchema, jsonSchema } from "ai";
import { isRecord } from "../internal/guards";
import {
  canonicalizeJsonValue,
  canonicalJsonByteLength,
  DEFAULT_HOST_COMPACTION_BUDGET_BYTES,
  isPortableToolName,
  sanitizeUntrustedToolText,
} from "./tool-schema-canonical";
import {
  SourceSchemaValidationError,
  type SourceSchemaValidationResult,
  validateAgainstSourceSchema,
} from "./tool-schema-validator";

export type ToolSchemaFidelity =
  "exact" | "lossy" | "reversible" | "unsupported";

export type ToolSchemaEnforcement =
  "descriptive" | "grammar" | "none" | "runtime";

export type ToolSchemaDecoder =
  "identity" | "none" | "null-sentinel-to-missing";

export interface ToolSchemaDiagnostic {
  readonly action: string;
  readonly code: string;
  readonly distinction_lost: boolean;
  readonly enforcement: ToolSchemaEnforcement;
  readonly fidelity: ToolSchemaFidelity;
  readonly message: string;
  readonly path: string;
}

export type ToolSchemaTargetId =
  | "anthropic.messages.tool.strict.raw"
  | "cohere.v2.chat.strict_tools"
  | "deepseek.beta.chat.function.strict"
  | "mcp.2026-07-28.inputSchema"
  | "openai-compatible.chat.function"
  | "openai.chat.function.strict"
  | "openai.responses.function.strict";

export interface ToolSchemaTargetProfile {
  readonly allowEmptyNoArgObject: boolean;
  readonly allowOneOf: boolean;
  readonly allowOpenObjects: boolean;
  readonly allowRecursion: boolean;
  readonly allPropertiesRequired: boolean;
  readonly evidence: "documented" | "source-code";
  readonly hostCompactionBudgetBytes?: number;
  readonly id: ToolSchemaTargetId;
  readonly requireClosedObjects: boolean;
  readonly supportedFormats?: ReadonlySet<string>;
  readonly unsupportedKeywords: ReadonlySet<string>;
  readonly verifiedAt: string;
}

export interface ToolSchemaCompileResult<TSource = unknown> {
  readonly decode: (wireArgs: unknown) => unknown;
  readonly decoder: ToolSchemaDecoder;
  readonly diagnostics: readonly ToolSchemaDiagnostic[];
  readonly targetId: ToolSchemaTargetId;
  readonly validate: (args: unknown) => SourceSchemaValidationResult<TSource>;
  readonly wireSchema?: Record<string, unknown>;
}

export interface ToolSchemaAuditOptions {
  readonly hostCompactionBudgetBytes?: number;
  readonly requireClosedObjects?: boolean;
}

export interface ToolSchemaAuditResult {
  readonly byteLength: number;
  readonly diagnostics: readonly ToolSchemaDiagnostic[];
  readonly ok: boolean;
}

const OPENAI_FORMATS = new Set([
  "date",
  "date-time",
  "duration",
  "email",
  "hostname",
  "ipv4",
  "ipv6",
  "time",
  "uuid",
]);

const DEEPSEEK_FORMATS = new Set(["email", "hostname", "ipv4", "ipv6", "uuid"]);

const ANTHROPIC_UNSUPPORTED_KEYWORDS = new Set([
  "exclusiveMaximum",
  "exclusiveMinimum",
  "maxItems",
  "maxLength",
  "maximum",
  "minLength",
  "minimum",
  "multipleOf",
]);

const DEEPSEEK_UNSUPPORTED_KEYWORDS = new Set([
  "maxItems",
  "maxLength",
  "minItems",
  "minLength",
]);

const COHERE_UNSUPPORTED_KEYWORDS = new Set([
  "allOf",
  "exclusiveMaximum",
  "exclusiveMinimum",
  "maxItems",
  "maxLength",
  "maximum",
  "minItems",
  "minLength",
  "minimum",
  "not",
  "oneOf",
]);

export const TOOL_SCHEMA_TARGET_PROFILES: Readonly<
  Record<ToolSchemaTargetId, ToolSchemaTargetProfile>
> = Object.freeze({
  "anthropic.messages.tool.strict.raw": Object.freeze({
    allPropertiesRequired: false,
    allowEmptyNoArgObject: true,
    allowOneOf: false,
    allowOpenObjects: false,
    allowRecursion: false,
    evidence: "documented",
    id: "anthropic.messages.tool.strict.raw",
    requireClosedObjects: true,
    unsupportedKeywords: ANTHROPIC_UNSUPPORTED_KEYWORDS,
    verifiedAt: "2026-12-18",
  }),
  "cohere.v2.chat.strict_tools": Object.freeze({
    allPropertiesRequired: false,
    allowEmptyNoArgObject: false,
    allowOneOf: false,
    allowOpenObjects: false,
    allowRecursion: false,
    evidence: "documented",
    id: "cohere.v2.chat.strict_tools",
    requireClosedObjects: true,
    unsupportedKeywords: COHERE_UNSUPPORTED_KEYWORDS,
    verifiedAt: "2026-12-18",
  }),
  "deepseek.beta.chat.function.strict": Object.freeze({
    allPropertiesRequired: true,
    allowEmptyNoArgObject: true,
    allowOneOf: false,
    allowOpenObjects: false,
    allowRecursion: true,
    evidence: "documented",
    id: "deepseek.beta.chat.function.strict",
    requireClosedObjects: true,
    supportedFormats: DEEPSEEK_FORMATS,
    unsupportedKeywords: DEEPSEEK_UNSUPPORTED_KEYWORDS,
    verifiedAt: "2026-12-18",
  }),
  "mcp.2026-07-28.inputSchema": Object.freeze({
    allPropertiesRequired: false,
    allowEmptyNoArgObject: true,
    allowOneOf: true,
    allowOpenObjects: true,
    allowRecursion: true,
    evidence: "documented",
    hostCompactionBudgetBytes: DEFAULT_HOST_COMPACTION_BUDGET_BYTES,
    id: "mcp.2026-07-28.inputSchema",
    requireClosedObjects: false,
    unsupportedKeywords: new Set<string>(),
    verifiedAt: "2026-12-18",
  }),
  "openai-compatible.chat.function": Object.freeze({
    allPropertiesRequired: false,
    allowEmptyNoArgObject: true,
    allowOneOf: true,
    allowOpenObjects: true,
    allowRecursion: true,
    evidence: "documented",
    id: "openai-compatible.chat.function",
    requireClosedObjects: false,
    unsupportedKeywords: new Set<string>(),
    verifiedAt: "2026-12-18",
  }),
  "openai.chat.function.strict": Object.freeze({
    allPropertiesRequired: true,
    allowEmptyNoArgObject: true,
    allowOneOf: false,
    allowOpenObjects: false,
    allowRecursion: true,
    evidence: "documented",
    id: "openai.chat.function.strict",
    requireClosedObjects: true,
    supportedFormats: OPENAI_FORMATS,
    unsupportedKeywords: new Set(["allOf", "not"]),
    verifiedAt: "2026-12-18",
  }),
  "openai.responses.function.strict": Object.freeze({
    allPropertiesRequired: true,
    allowEmptyNoArgObject: true,
    allowOneOf: false,
    allowOpenObjects: false,
    allowRecursion: true,
    evidence: "documented",
    id: "openai.responses.function.strict",
    requireClosedObjects: true,
    supportedFormats: OPENAI_FORMATS,
    unsupportedKeywords: new Set(["allOf", "not"]),
    verifiedAt: "2026-12-18",
  }),
});

/**
 * Audits a tool name and JSON Schema against the core portable schema
 * invariants: portable name, object root, honest `required` matching
 * `properties` without duplicates, no bare boolean schemas, no external `$ref`,
 * single schema-valued `items`, closed objects, and host compaction budgets.
 */
export function auditToolSchema(
  name: string,
  schema: unknown,
  options: ToolSchemaAuditOptions = {}
): ToolSchemaAuditResult {
  const diagnostics: ToolSchemaDiagnostic[] = [];
  const budget =
    options.hostCompactionBudgetBytes ?? DEFAULT_HOST_COMPACTION_BUDGET_BYTES;
  const requireClosed = options.requireClosedObjects ?? true;

  if (!isPortableToolName(name)) {
    diagnostics.push({
      action:
        "Rename the tool to match ^[a-zA-Z0-9_-]{1,64}$ (for example service_verb_noun).",
      code: "NON_PORTABLE_TOOL_NAME",
      distinction_lost: false,
      enforcement: "none",
      fidelity: "unsupported",
      message: `Tool name "${sanitizeUntrustedToolText(name)}" violates portable identifier pattern ^[a-zA-Z0-9_-]{1,64}$.`,
      path: "$",
    });
  }

  if (!isRecord(schema)) {
    diagnostics.push({
      action: 'Provide a JSON Schema object with type: "object".',
      code: "NON_OBJECT_SCHEMA",
      distinction_lost: false,
      enforcement: "none",
      fidelity: "unsupported",
      message: "Tool input schema must be a JSON Schema object.",
      path: "$",
    });
    return { byteLength: 0, diagnostics, ok: false };
  }

  if (schema.type !== "object") {
    diagnostics.push({
      action:
        'Wrap tool arguments in a root object schema (use {"type":"object","additionalProperties":false} for no-arg tools).',
      code: "NON_OBJECT_ROOT",
      distinction_lost: false,
      enforcement: "none",
      fidelity: "unsupported",
      message: "Portable tool input schemas must have an object root.",
      path: "$",
    });
  }

  if (Array.isArray(schema.anyOf) || Array.isArray(schema.oneOf)) {
    diagnostics.push({
      action:
        "Hoist shared properties to the object root and nest unions inside properties.",
      code: "ROOT_UNION_UNSUPPORTED",
      distinction_lost: false,
      enforcement: "none",
      fidelity: "unsupported",
      message: "Root-level anyOf/oneOf is not portable across tool targets.",
      path: "$",
    });
  }

  auditSchemaNode(schema, "$", requireClosed, diagnostics, new Set());

  const byteLength = canonicalJsonByteLength(schema);
  if (byteLength > budget) {
    diagnostics.push({
      action: `Trim descriptions or flatten nesting so canonical inputSchema stays <= ${budget} bytes.`,
      code: "HOST_COMPACTION_BUDGET_EXCEEDED",
      distinction_lost: false,
      enforcement: "descriptive",
      fidelity: "lossy",
      message: `Canonical inputSchema is ${byteLength} bytes, exceeding host compaction threshold of ${budget} bytes.`,
      path: "$",
    });
  }

  const ok = !diagnostics.some(
    (diagnostic) =>
      diagnostic.fidelity === "unsupported" || diagnostic.distinction_lost
  );
  return { byteLength, diagnostics, ok };
}

/**
 * Compiles a semantic source JSON Schema for a versioned target profile,
 * emitting explicit diagnostics for every lowered, widened, or blocked feature
 * (zero silent loss) alongside a deterministic decoder and source validator.
 */
export function compileToolInputSchema<TSource = unknown>(
  sourceSchema: Record<string, unknown>,
  targetId: ToolSchemaTargetId
): ToolSchemaCompileResult<TSource> {
  const profile = TOOL_SCHEMA_TARGET_PROFILES[targetId];
  const diagnostics: ToolSchemaDiagnostic[] = [];
  const nullSentinelPaths = new Set<string>();
  let blocked = false;

  if (sourceSchema.type !== "object") {
    diagnostics.push({
      action: "Use an object root schema for tool input.",
      code: "NON_OBJECT_ROOT",
      distinction_lost: false,
      enforcement: "none",
      fidelity: "unsupported",
      message: `Target "${targetId}" requires an object root schema.`,
      path: "$",
    });
    blocked = true;
  }

  if (Array.isArray(sourceSchema.anyOf) || Array.isArray(sourceSchema.oneOf)) {
    diagnostics.push({
      action:
        "Replace root union with a single object root containing nested unions.",
      code: "ROOT_UNION_UNSUPPORTED",
      distinction_lost: false,
      enforcement: "none",
      fidelity: "unsupported",
      message: `Target "${targetId}" rejects root-level anyOf/oneOf unions.`,
      path: "$",
    });
    blocked = true;
  }

  const compiled = blocked
    ? undefined
    : compileNode({
        diagnostics,
        nullSentinelPaths,
        onBlock: () => {
          blocked = true;
        },
        path: "$",
        profile,
        rootSchema: sourceSchema,
        schema: sourceSchema,
        visitingRefs: new Set(),
      });

  const wireSchema =
    !blocked && compiled
      ? (canonicalizeJsonValue(compiled) as Record<string, unknown>)
      : undefined;

  if (
    wireSchema &&
    profile.hostCompactionBudgetBytes !== undefined &&
    canonicalJsonByteLength(wireSchema) > profile.hostCompactionBudgetBytes
  ) {
    diagnostics.push({
      action: `Reduce inputSchema below ${profile.hostCompactionBudgetBytes} bytes to avoid silent host compaction.`,
      code: "HOST_COMPACTION_BUDGET_EXCEEDED",
      distinction_lost: false,
      enforcement: "descriptive",
      fidelity: "lossy",
      message: `Compiled wireSchema exceeds ${profile.hostCompactionBudgetBytes} bytes.`,
      path: "$",
    });
  }

  let decoder: ToolSchemaDecoder = "identity";
  if (blocked) {
    decoder = "none";
  } else if (nullSentinelPaths.size > 0) {
    decoder = "null-sentinel-to-missing";
  }

  const decode = (wireArgs: unknown): unknown => {
    if (decoder !== "null-sentinel-to-missing") {
      return wireArgs;
    }
    return decodeNullSentinels(wireArgs, "$", nullSentinelPaths);
  };

  const validate = (args: unknown): SourceSchemaValidationResult<TSource> =>
    validateAgainstSourceSchema<TSource>(sourceSchema, decode(args));

  return {
    decode,
    decoder,
    diagnostics,
    targetId,
    validate,
    ...(wireSchema === undefined ? {} : { wireSchema }),
  };
}

/**
 * Wraps a JSON Schema source contract as an AI SDK `FlexibleSchema` with
 * canonical deterministic key ordering AND strict runtime source-contract
 * validation before tool execution.
 */
export function createStrictToolInputSchema<T = unknown>(
  sourceSchema: Record<string, unknown>,
  options: { readonly targetId?: ToolSchemaTargetId } = {}
): FlexibleSchema<T> {
  const targetId = options.targetId ?? "openai-compatible.chat.function";
  const compiled = compileToolInputSchema<T>(sourceSchema, targetId);
  if (!compiled.wireSchema) {
    const reason =
      compiled.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ") ||
      "Schema is unsupported for target.";
    throw new TypeError(
      `Cannot compile tool input schema for ${targetId}: ${reason}`
    );
  }
  return jsonSchema<T>(
    compiled.wireSchema as Parameters<typeof jsonSchema>[0],
    {
      validate: (value) => {
        const checked = compiled.validate(value);
        if (checked.ok) {
          return { success: true, value: checked.value };
        }
        return {
          error: new SourceSchemaValidationError(checked.error, checked.issues),
          success: false,
        };
      },
    }
  );
}

function auditObjectSection(
  node: Record<string, unknown>,
  path: string,
  requireClosed: boolean,
  diagnostics: ToolSchemaDiagnostic[],
  seen: Set<object>
): void {
  const props = isRecord(node.properties) ? node.properties : {};
  const required = Array.isArray(node.required) ? node.required : [];
  const seenRequired = new Set<string>();
  for (const entry of required) {
    if (typeof entry !== "string") {
      continue;
    }
    if (seenRequired.has(entry)) {
      diagnostics.push({
        action: `Remove duplicate required field "${entry}".`,
        code: "DUPLICATE_REQUIRED_FIELD",
        distinction_lost: false,
        enforcement: "none",
        fidelity: "unsupported",
        message: `Duplicate entry "${entry}" in required at ${path}.`,
        path: `${path}.required`,
      });
    }
    seenRequired.add(entry);
    if (!Object.hasOwn(props, entry)) {
      diagnostics.push({
        action: `Add "${entry}" to properties or remove it from required.`,
        code: "REQUIRED_FIELD_MISSING_FROM_PROPERTIES",
        distinction_lost: false,
        enforcement: "none",
        fidelity: "unsupported",
        message: `Required field "${entry}" does not exist in properties at ${path}.`,
        path: `${path}.required`,
      });
    }
  }

  if (requireClosed && node.additionalProperties !== false) {
    diagnostics.push({
      action: "Set additionalProperties: false on every closed object.",
      code: "OBJECT_NOT_CLOSED",
      distinction_lost: false,
      enforcement: "runtime",
      fidelity: "lossy",
      message: `Object at ${path} omits additionalProperties: false.`,
      path,
    });
  }

  for (const [key, propSchema] of Object.entries(props)) {
    auditChildSchema(
      propSchema,
      `${path}.properties.${key}`,
      requireClosed,
      diagnostics,
      seen
    );
  }
}

function auditChildSchema(
  candidate: unknown,
  path: string,
  requireClosed: boolean,
  diagnostics: ToolSchemaDiagnostic[],
  seen: Set<object>
): void {
  if (typeof candidate === "boolean") {
    diagnostics.push({
      action:
        "Replace bare boolean schema with an explicit JSON Schema object.",
      code: "BARE_BOOLEAN_SCHEMA",
      distinction_lost: false,
      enforcement: "none",
      fidelity: "unsupported",
      message: `Bare boolean schema at ${path} is not portable.`,
      path,
    });
    return;
  }
  if (isRecord(candidate)) {
    auditSchemaNode(candidate, path, requireClosed, diagnostics, seen);
  }
}

function auditCompositeAndDefs(
  node: Record<string, unknown>,
  path: string,
  requireClosed: boolean,
  diagnostics: ToolSchemaDiagnostic[],
  seen: Set<object>
): void {
  for (const compositeKey of ["anyOf", "oneOf", "allOf"] as const) {
    const branches = node[compositeKey];
    if (!Array.isArray(branches)) {
      continue;
    }
    for (let index = 0; index < branches.length; index += 1) {
      auditChildSchema(
        branches[index],
        `${path}.${compositeKey}[${index}]`,
        requireClosed,
        diagnostics,
        seen
      );
    }
  }

  for (const defKey of ["$defs", "definitions"] as const) {
    const defs = node[defKey];
    if (!isRecord(defs)) {
      continue;
    }
    for (const [key, defSchema] of Object.entries(defs)) {
      if (isRecord(defSchema)) {
        auditSchemaNode(
          defSchema,
          `${path}.${defKey}.${key}`,
          requireClosed,
          diagnostics,
          seen
        );
      }
    }
  }
}

function auditSchemaNode(
  node: Record<string, unknown>,
  path: string,
  requireClosed: boolean,
  diagnostics: ToolSchemaDiagnostic[],
  seen: Set<object>
): void {
  if (seen.has(node)) {
    return;
  }
  seen.add(node);

  if (typeof node.$ref === "string" && !node.$ref.startsWith("#/")) {
    diagnostics.push({
      action: "Inline external references locally before compilation.",
      code: "EXTERNAL_REF_FORBIDDEN",
      distinction_lost: false,
      enforcement: "none",
      fidelity: "unsupported",
      message: `External $ref "${sanitizeUntrustedToolText(node.$ref)}" is forbidden.`,
      path: `${path}.$ref`,
    });
  }

  if (node.type === "array") {
    if (isRecord(node.items)) {
      auditSchemaNode(
        node.items,
        `${path}.items`,
        requireClosed,
        diagnostics,
        seen
      );
    } else {
      diagnostics.push({
        action:
          "Specify a single schema-valued `items` object for every array.",
        code: "ARRAY_ITEMS_REQUIRED",
        distinction_lost: false,
        enforcement: "none",
        fidelity: "unsupported",
        message: `Array at ${path} must define a single schema-valued \`items\` object.`,
        path: `${path}.items`,
      });
    }
  }

  if (node.type === "object" || isRecord(node.properties)) {
    auditObjectSection(node, path, requireClosed, diagnostics, seen);
  }

  auditCompositeAndDefs(node, path, requireClosed, diagnostics, seen);
}

interface CompileNodeContext {
  readonly diagnostics: ToolSchemaDiagnostic[];
  readonly nullSentinelPaths: Set<string>;
  readonly onBlock: () => void;
  readonly path: string;
  readonly profile: ToolSchemaTargetProfile;
  readonly rootSchema: Record<string, unknown>;
  readonly schema: Record<string, unknown>;
  readonly visitingRefs: Set<string>;
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: compiler lowers each JSON Schema construct with explicit per-keyword diagnostics.
function compileNode(
  ctx: CompileNodeContext
): Record<string, unknown> | undefined {
  const { diagnostics, nullSentinelPaths, onBlock, path, profile, schema } =
    ctx;
  const out: Record<string, unknown> = {};

  if (typeof schema.$ref === "string") {
    if (!schema.$ref.startsWith("#/")) {
      diagnostics.push({
        action: "Inline external $ref before compilation.",
        code: "EXTERNAL_REF_FORBIDDEN",
        distinction_lost: false,
        enforcement: "none",
        fidelity: "unsupported",
        message: `External $ref "${sanitizeUntrustedToolText(schema.$ref)}" is forbidden.`,
        path: `${path}.$ref`,
      });
      onBlock();
      return;
    }
    if (ctx.visitingRefs.has(schema.$ref) && !profile.allowRecursion) {
      diagnostics.push({
        action: `Remove recursive $ref "${schema.$ref}" or pick a target that supports recursion.`,
        code: "RECURSIVE_REF_UNSUPPORTED",
        distinction_lost: false,
        enforcement: "none",
        fidelity: "unsupported",
        message: `Target "${profile.id}" does not support recursive $ref "${schema.$ref}".`,
        path: `${path}.$ref`,
      });
      onBlock();
      return;
    }
    out.$ref = schema.$ref;
  }

  for (const [key, value] of Object.entries(schema)) {
    if (
      key === "$ref" ||
      key === "properties" ||
      key === "required" ||
      key === "additionalProperties" ||
      key === "items" ||
      key === "anyOf" ||
      key === "oneOf" ||
      key === "allOf" ||
      key === "$defs" ||
      key === "definitions"
    ) {
      continue;
    }

    if (profile.unsupportedKeywords.has(key)) {
      if (key === "not") {
        diagnostics.push({
          action: "Rewrite schema without `not` for this strict target.",
          code: "UNSUPPORTED_KEYWORD_BLOCKED",
          distinction_lost: true,
          enforcement: "none",
          fidelity: "unsupported",
          message: `Target "${profile.id}" rejects keyword "${key}".`,
          path: `${path}.${key}`,
        });
        onBlock();
        return;
      }
      diagnostics.push({
        action: "Enforce this constraint in the Layer 4 runtime validator.",
        code: "KEYWORD_DROPPED_FOR_TARGET",
        distinction_lost: false,
        enforcement: "runtime",
        fidelity: "lossy",
        message: `Dropped "${key}" for target "${profile.id}"; runtime validator enforces it.`,
        path: `${path}.${key}`,
      });
      continue;
    }

    if (
      key === "format" &&
      typeof value === "string" &&
      profile.supportedFormats &&
      !profile.supportedFormats.has(value)
    ) {
      diagnostics.push({
        action: `Validate format "${value}" in the Layer 4 runtime validator.`,
        code: "FORMAT_DROPPED_FOR_TARGET",
        distinction_lost: false,
        enforcement: "runtime",
        fidelity: "lossy",
        message: `Dropped unsupported format "${value}" for target "${profile.id}".`,
        path: `${path}.format`,
      });
      continue;
    }

    out[key] = value;
  }

  for (const defKey of ["$defs", "definitions"] as const) {
    const defs = schema[defKey];
    if (isRecord(defs)) {
      const compiledDefs: Record<string, unknown> = {};
      for (const [name, defSchema] of Object.entries(defs)) {
        if (!isRecord(defSchema)) {
          continue;
        }
        const refKey = `#/${defKey}/${name}`;
        const nextVisiting = new Set(ctx.visitingRefs);
        nextVisiting.add(refKey);
        const compiledDef = compileNode({
          ...ctx,
          path: `${path}.${defKey}.${name}`,
          schema: defSchema,
          visitingRefs: nextVisiting,
        });
        if (compiledDef) {
          compiledDefs[name] = compiledDef;
        }
      }
      out[defKey] = compiledDefs;
    }
  }

  if (Array.isArray(schema.allOf)) {
    if (profile.unsupportedKeywords.has("allOf")) {
      diagnostics.push({
        action: "Flatten allOf subschemas before compiling for this target.",
        code: "ALL_OF_UNSUPPORTED",
        distinction_lost: true,
        enforcement: "none",
        fidelity: "unsupported",
        message: `Target "${profile.id}" rejects allOf.`,
        path: `${path}.allOf`,
      });
      onBlock();
      return;
    }
    const branches: Record<string, unknown>[] = [];
    for (let index = 0; index < schema.allOf.length; index += 1) {
      const branch = schema.allOf[index];
      if (isRecord(branch)) {
        const compiled = compileNode({
          ...ctx,
          path: `${path}.allOf[${index}]`,
          schema: branch,
        });
        if (compiled) {
          branches.push(compiled);
        }
      }
    }
    out.allOf = branches;
  }

  if (Array.isArray(schema.anyOf)) {
    const branches: Record<string, unknown>[] = [];
    for (let index = 0; index < schema.anyOf.length; index += 1) {
      const branch = schema.anyOf[index];
      if (isRecord(branch)) {
        const compiled = compileNode({
          ...ctx,
          path: `${path}.anyOf[${index}]`,
          schema: branch,
        });
        if (compiled) {
          branches.push(compiled);
        }
      }
    }
    out.anyOf = branches;
  }

  if (Array.isArray(schema.oneOf)) {
    if (profile.unsupportedKeywords.has("oneOf")) {
      diagnostics.push({
        action: "Use anyOf or split tools when targeting Cohere strict mode.",
        code: "ONE_OF_UNSUPPORTED",
        distinction_lost: true,
        enforcement: "none",
        fidelity: "unsupported",
        message: `Target "${profile.id}" rejects oneOf.`,
        path: `${path}.oneOf`,
      });
      onBlock();
      return;
    }
    const branches: Record<string, unknown>[] = [];
    for (let index = 0; index < schema.oneOf.length; index += 1) {
      const branch = schema.oneOf[index];
      if (isRecord(branch)) {
        const compiled = compileNode({
          ...ctx,
          path: `${path}.oneOf[${index}]`,
          schema: branch,
        });
        if (compiled) {
          branches.push(compiled);
        }
      }
    }
    if (profile.allowOneOf) {
      out.oneOf = branches;
    } else {
      out.anyOf = branches;
      diagnostics.push({
        action:
          "Enforce exclusive branch matching in the Layer 4 runtime validator.",
        code: "ONE_OF_LOWERED_TO_ANY_OF",
        distinction_lost: false,
        enforcement: "runtime",
        fidelity: "lossy",
        message: `Lowered oneOf to anyOf for target "${profile.id}"; runtime validator enforces exclusivity.`,
        path: `${path}.oneOf`,
      });
    }
  }

  if (isRecord(schema.items)) {
    const compiledItems = compileNode({
      ...ctx,
      path: `${path}.items`,
      schema: schema.items,
    });
    if (compiledItems) {
      out.items = compiledItems;
    }
  }

  if (schema.type === "object" || isRecord(schema.properties)) {
    compileObjectSection({
      ...ctx,
      out,
      nullSentinelPaths,
    });
  }

  return out;
}

function compileObjectProperty(
  ctx: CompileNodeContext,
  key: string,
  rawProp: unknown,
  isRequired: boolean,
  compiledProps: Record<string, unknown>,
  compiledRequired: string[]
): boolean {
  const { diagnostics, nullSentinelPaths, onBlock, path, profile } = ctx;
  if (!isRecord(rawProp)) {
    diagnostics.push({
      action: "Replace non-object property schema with a JSON Schema object.",
      code: "BARE_BOOLEAN_SCHEMA",
      distinction_lost: false,
      enforcement: "none",
      fidelity: "unsupported",
      message: `Non-object property schema at ${path}.${key} is unsupported.`,
      path: `${path}.${key}`,
    });
    onBlock();
    return false;
  }

  const propPath = `${path}.${key}`;
  const compiledProp = compileNode({
    ...ctx,
    path: propPath,
    schema: rawProp,
  });
  if (!compiledProp) {
    return false;
  }

  if (isRequired || !profile.allPropertiesRequired) {
    compiledProps[key] = compiledProp;
    if (isRequired) {
      compiledRequired.push(key);
    }
    return true;
  }

  // Optional field on an all-properties-required target (C04 vs C05).
  if (schemaPermitsNull(rawProp)) {
    diagnostics.push({
      action:
        "Reject by default or explicitly choose whether missing and null may be merged in the contract.",
      code: "OPTIONAL_NULLABLE_STATE_COLLAPSE",
      distinction_lost: true,
      enforcement: "none",
      fidelity: "lossy",
      message: `Optional nullable field "${key}" at ${propPath} collapses missing vs explicit null on "${profile.id}".`,
      path: propPath,
    });
    onBlock();
    return false;
  }

  compiledProps[key] = encodeOptionalAsNullSentinel(compiledProp);
  compiledRequired.push(key);
  nullSentinelPaths.add(propPath);
  diagnostics.push({
    action:
      "Decode wire null back to missing before validating against the source contract.",
    code: "OPTIONAL_ENCODED_AS_NULL_SENTINEL",
    distinction_lost: false,
    enforcement: "grammar",
    fidelity: "reversible",
    message: `Encoded optional non-nullable "${key}" as required T | null for "${profile.id}" (reversible via null-sentinel-to-missing).`,
    path: propPath,
  });
  return true;
}

function compileObjectSection(
  ctx: CompileNodeContext & { readonly out: Record<string, unknown> }
): void {
  const { diagnostics, onBlock, out, path, profile, schema } = ctx;
  const sourceProps = isRecord(schema.properties) ? schema.properties : {};
  const propKeys = Object.keys(sourceProps);
  const sourceRequired = new Set(
    Array.isArray(schema.required)
      ? schema.required.filter(
          (entry): entry is string => typeof entry === "string"
        )
      : []
  );

  // Open object policy (C07): intentionally open maps cannot be silently closed.
  const isIntentionallyOpen =
    schema.additionalProperties === true ||
    isRecord(schema.additionalProperties);
  if (isIntentionallyOpen && !profile.allowOpenObjects) {
    diagnostics.push({
      action:
        "Model dynamic maps as an array of { key, value } entries or disable strict mode for this tool.",
      code: "OPEN_OBJECT_UNSUPPORTED",
      distinction_lost: true,
      enforcement: "none",
      fidelity: "unsupported",
      message: `Target "${profile.id}" requires closed objects and cannot preserve open map at ${path}.`,
      path,
    });
    onBlock();
    return;
  }

  if (!profile.allowEmptyNoArgObject && sourceRequired.size === 0) {
    diagnostics.push({
      action: `Withhold this tool from "${profile.id}" strict mode; never add a dummy required field.`,
      code: "NO_REQUIRED_PROPERTIES_UNSUPPORTED",
      distinction_lost: false,
      enforcement: "none",
      fidelity: "unsupported",
      message: `Target "${profile.id}" requires at least 1 required property on object at ${path}.`,
      path,
    });
    onBlock();
    return;
  }

  if (profile.requireClosedObjects) {
    if (schema.additionalProperties === undefined) {
      diagnostics.push({
        action:
          "Explicitly declare additionalProperties: false in the source schema.",
        code: "ADDITIONAL_PROPERTIES_CLOSED",
        distinction_lost: false,
        enforcement: "grammar",
        fidelity: "exact",
        message: `Injected additionalProperties: false at ${path} for strict target "${profile.id}".`,
        path,
      });
    }
    out.additionalProperties = false;
  } else if (schema.additionalProperties !== undefined) {
    out.additionalProperties = schema.additionalProperties;
  }

  const compiledProps: Record<string, unknown> = {};
  const compiledRequired: string[] = [];

  for (const key of propKeys) {
    const ok = compileObjectProperty(
      ctx,
      key,
      sourceProps[key],
      sourceRequired.has(key),
      compiledProps,
      compiledRequired
    );
    if (!ok) {
      return;
    }
  }

  out.properties = compiledProps;
  out.required = compiledRequired;
}

function schemaPermitsNull(schema: Record<string, unknown>): boolean {
  if (schema.nullable === true) {
    return true;
  }
  if (schema.type === "null") {
    return true;
  }
  if (Array.isArray(schema.type) && schema.type.includes("null")) {
    return true;
  }
  if (Array.isArray(schema.enum) && schema.enum.includes(null)) {
    return true;
  }
  if (
    Array.isArray(schema.anyOf) &&
    schema.anyOf.some((branch) => isRecord(branch) && schemaPermitsNull(branch))
  ) {
    return true;
  }
  if (
    Array.isArray(schema.oneOf) &&
    schema.oneOf.some((branch) => isRecord(branch) && schemaPermitsNull(branch))
  ) {
    return true;
  }
  return false;
}

function encodeOptionalAsNullSentinel(
  compiledProp: Record<string, unknown>
): Record<string, unknown> {
  // If $ref or composition is present, wrap in anyOf: [prop, { type: "null" }].
  if (
    typeof compiledProp.$ref === "string" ||
    Array.isArray(compiledProp.anyOf) ||
    Array.isArray(compiledProp.oneOf)
  ) {
    return {
      anyOf: [compiledProp, { type: "null" }],
    };
  }
  const encoded: Record<string, unknown> = { ...compiledProp };
  if (typeof encoded.type === "string") {
    encoded.type = [encoded.type, "null"];
  } else if (Array.isArray(encoded.type)) {
    encoded.type = encoded.type.includes("null")
      ? encoded.type
      : [...encoded.type, "null"];
  } else {
    return {
      anyOf: [compiledProp, { type: "null" }],
    };
  }
  if (Array.isArray(encoded.enum) && !encoded.enum.includes(null)) {
    encoded.enum = [...encoded.enum, null];
  }
  return encoded;
}

function decodeNullSentinels(
  value: unknown,
  path: string,
  sentinelPaths: ReadonlySet<string>
): unknown {
  if (Array.isArray(value)) {
    return value.map((item) =>
      decodeNullSentinels(item, `${path}.items`, sentinelPaths)
    );
  }
  if (!isRecord(value)) {
    return value;
  }
  const decoded: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    const childPath = `${path}.${key}`;
    if (entry === null && sentinelPaths.has(childPath)) {
      continue;
    }
    decoded[key] = decodeNullSentinels(entry, childPath, sentinelPaths);
  }
  return decoded;
}
