import { isRecord } from "../internal/guards";
import {
  canonicalJsonByteLength,
  sanitizeUntrustedToolText,
} from "./tool-schema-canonical";

/** Stable model-visible tool execution error codes. */
export type ToolExecutionErrorCode =
  | "AUTH_SCOPE_DENIED"
  | "CONFLICT"
  | "NOT_FOUND"
  | "RATE_LIMITED"
  | "UPSTREAM_TIMEOUT"
  | "UPSTREAM_UNAVAILABLE"
  | "VALIDATION_ERROR";

export interface ToolValidationIssue {
  readonly code: string;
  readonly message: string;
  readonly path: string;
}

export interface ActionableToolErrorDetail {
  readonly code: ToolExecutionErrorCode;
  readonly issues?: readonly ToolValidationIssue[];
  readonly message: string;
  readonly retry_hint: string;
  readonly retryable: boolean;
}

export interface ActionableToolErrorPayload {
  readonly error: ActionableToolErrorDetail;
  readonly success: false;
}

export interface CreateActionableToolErrorOptions {
  readonly code: ToolExecutionErrorCode;
  readonly issues?: readonly ToolValidationIssue[];
  readonly message: string;
  readonly retryable: boolean;
  readonly retryHint: string;
}

export interface SourceSchemaValidationOptions {
  readonly maxDepth?: number;
  readonly maxPatternLength?: number;
  readonly maxSchemaBytes?: number;
}

export type SourceSchemaValidationResult<T = unknown> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly error: ActionableToolErrorPayload;
      readonly issues: readonly ToolValidationIssue[];
      readonly ok: false;
    };

/**
 * Branded error thrown by runtime source-contract schema validation so
 * `normalizeInvalidToolResults` can safely surface sanitized, actionable
 * recovery hints without echoing untrusted raw input or secrets.
 */
export class SourceSchemaValidationError extends Error {
  readonly code: ToolExecutionErrorCode = "VALIDATION_ERROR";
  readonly issues: readonly ToolValidationIssue[];
  override readonly name = "SourceSchemaValidationError";
  readonly payload: ActionableToolErrorPayload;
  readonly retryHint: string;
  readonly retryable: boolean;

  constructor(
    payload: ActionableToolErrorPayload,
    issues: readonly ToolValidationIssue[]
  ) {
    super(payload.error.message);
    this.issues = issues;
    this.payload = payload;
    this.retryHint = payload.error.retry_hint;
    this.retryable = payload.error.retryable;
  }
}

const DEFAULT_MAX_DEPTH = 32;
const DEFAULT_MAX_SCHEMA_BYTES = 256 * 1024;
const DEFAULT_MAX_PATTERN_LENGTH = 512;

const EXTERNAL_REF_SCHEME_PATTERN = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const NESTED_QUANTIFIER_PATTERN =
  /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const DATE_TIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const MAX_EMAIL_LENGTH = 254;
const MAX_EMAIL_LOCAL_LENGTH = 64;
const WHITESPACE_PATTERN = /\s/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IPV4_PATTERN =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const IPV6_PATTERN = /^[0-9a-fA-F:]+$/;
const HOSTNAME_PATTERN =
  /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;

export function createActionableToolError(
  options: CreateActionableToolErrorOptions
): ActionableToolErrorPayload {
  return {
    error: {
      code: options.code,
      ...(options.issues && options.issues.length > 0
        ? { issues: options.issues }
        : {}),
      message: sanitizeUntrustedToolText(options.message, 320),
      retry_hint: sanitizeUntrustedToolText(options.retryHint, 240),
      retryable: options.retryable,
    },
    success: false,
  };
}

function isUnsafeRegexPattern(
  pattern: string,
  maxLength = DEFAULT_MAX_PATTERN_LENGTH
): boolean {
  if (pattern.length > maxLength) {
    return true;
  }
  return NESTED_QUANTIFIER_PATTERN.test(pattern);
}

/**
 * Validates tool arguments against a JSON Schema semantic source contract
 * before handler execution. Fails closed on external `$ref`/`$id` URIs,
 * unsafe regex patterns, oversized schemas, or excessive nesting depth.
 */
export function validateAgainstSourceSchema<T = unknown>(
  schema: unknown,
  value: unknown,
  options: SourceSchemaValidationOptions = {}
): SourceSchemaValidationResult<T> {
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxSchemaBytes = options.maxSchemaBytes ?? DEFAULT_MAX_SCHEMA_BYTES;
  const maxPatternLength =
    options.maxPatternLength ?? DEFAULT_MAX_PATTERN_LENGTH;

  if (!isRecord(schema)) {
    return failValidation(
      [
        {
          code: "INVALID_SCHEMA",
          message: "Tool input schema must be a JSON Schema object.",
          path: "$",
        },
      ],
      "Fix the tool's source JSON Schema before invoking this tool.",
      false
    );
  }

  let byteSize: number;
  try {
    byteSize = canonicalJsonByteLength(schema);
  } catch {
    return failValidation(
      [
        {
          code: "INVALID_SCHEMA",
          message: "Tool input schema is not serializable JSON.",
          path: "$",
        },
      ],
      "Provide a finite, acyclic JSON Schema object.",
      false
    );
  }
  if (byteSize > maxSchemaBytes) {
    return failValidation(
      [
        {
          code: "SCHEMA_TOO_LARGE",
          message: `Tool input schema exceeds the ${maxSchemaBytes}-byte safety ceiling.`,
          path: "$",
        },
      ],
      "Reduce schema size or split the tool before retrying.",
      false
    );
  }

  const securityIssues: ToolValidationIssue[] = [];
  inspectSchemaSafety(
    schema,
    "$",
    0,
    maxDepth,
    maxPatternLength,
    securityIssues
  );
  if (securityIssues.length > 0) {
    return failValidation(
      securityIssues,
      "Remove external $ref/$id URIs, unsafe regexes, or excessive nesting from the schema.",
      false
    );
  }

  const issues: ToolValidationIssue[] = [];
  validateNode({
    depth: 0,
    issues,
    maxDepth,
    maxPatternLength,
    path: "$",
    rootSchema: schema,
    schema,
    value,
  });

  if (issues.length === 0) {
    return { ok: true, value: value as T };
  }

  const primary = issues[0];
  const retryHint = buildRecoveryHint(issues);
  return failValidation(issues, retryHint, true, primary?.message);
}

function failValidation(
  issues: readonly ToolValidationIssue[],
  retryHint: string,
  retryable: boolean,
  summary?: string
): {
  readonly error: ActionableToolErrorPayload;
  readonly issues: readonly ToolValidationIssue[];
  readonly ok: false;
} {
  return {
    error: createActionableToolError({
      code: "VALIDATION_ERROR",
      issues,
      message:
        summary ??
        issues[0]?.message ??
        "Tool arguments failed source-contract validation.",
      retryHint,
      retryable,
    }),
    issues,
    ok: false,
  };
}

function inspectPatternSafety(
  pattern: string,
  path: string,
  maxPatternLength: number,
  issues: ToolValidationIssue[]
): void {
  if (isUnsafeRegexPattern(pattern, maxPatternLength)) {
    issues.push({
      code: "UNSAFE_REGEX_PATTERN",
      message:
        "Schema pattern exceeds safety limits or contains nested quantifiers.",
      path: `${path}.pattern`,
    });
    return;
  }
  try {
    const compiled = new RegExp(pattern);
    void compiled;
  } catch {
    issues.push({
      code: "INVALID_REGEX_PATTERN",
      message: "Schema pattern is not a valid regular expression.",
      path: `${path}.pattern`,
    });
  }
}

function inspectSchemaSafety(
  node: unknown,
  path: string,
  depth: number,
  maxDepth: number,
  maxPatternLength: number,
  issues: ToolValidationIssue[]
): void {
  if (depth > maxDepth) {
    issues.push({
      code: "SCHEMA_DEPTH_EXCEEDED",
      message: `Schema nesting depth exceeds maximum of ${maxDepth}.`,
      path,
    });
    return;
  }
  if (!isRecord(node)) {
    return;
  }
  if (typeof node.$ref === "string" && !node.$ref.startsWith("#/")) {
    issues.push({
      code: "EXTERNAL_REF_FORBIDDEN",
      message: `External or non-local $ref "${sanitizeUntrustedToolText(node.$ref)}" is forbidden.`,
      path: `${path}.$ref`,
    });
  }
  if (
    typeof node.$id === "string" &&
    EXTERNAL_REF_SCHEME_PATTERN.test(node.$id)
  ) {
    issues.push({
      code: "EXTERNAL_ID_FORBIDDEN",
      message: `External URI $id "${sanitizeUntrustedToolText(node.$id)}" is forbidden.`,
      path: `${path}.$id`,
    });
  }
  if (typeof node.pattern === "string") {
    inspectPatternSafety(node.pattern, path, maxPatternLength, issues);
  }
  for (const [key, child] of Object.entries(node)) {
    if (Array.isArray(child)) {
      for (let index = 0; index < child.length; index += 1) {
        inspectSchemaSafety(
          child[index],
          `${path}.${key}[${index}]`,
          depth + 1,
          maxDepth,
          maxPatternLength,
          issues
        );
      }
    } else if (isRecord(child)) {
      inspectSchemaSafety(
        child,
        `${path}.${key}`,
        depth + 1,
        maxDepth,
        maxPatternLength,
        issues
      );
    }
  }
}

interface ValidateNodeInput {
  readonly depth: number;
  readonly issues: ToolValidationIssue[];
  readonly maxDepth: number;
  readonly maxPatternLength: number;
  readonly path: string;
  readonly rootSchema: Record<string, unknown>;
  readonly schema: Record<string, unknown>;
  readonly value: unknown;
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: JSON Schema keyword dispatch is clearer as one cohesive validator pass.
function validateNode(input: ValidateNodeInput): void {
  const { depth, issues, maxDepth, maxPatternLength, path, rootSchema, value } =
    input;
  if (depth > maxDepth) {
    issues.push({
      code: "MAX_DEPTH_EXCEEDED",
      message: `Validation depth exceeded ${maxDepth} at ${path}.`,
      path,
    });
    return;
  }

  let schema = input.schema;
  if (typeof schema.$ref === "string") {
    const resolved = resolveLocalRef(rootSchema, schema.$ref);
    if (!resolved) {
      issues.push({
        code: "UNRESOLVED_REF",
        message: `Unresolved local $ref "${sanitizeUntrustedToolText(schema.$ref)}" at ${path}.`,
        path,
      });
      return;
    }
    schema = resolved;
  }

  if (Array.isArray(schema.allOf)) {
    for (const branch of schema.allOf) {
      if (isRecord(branch)) {
        validateNode({ ...input, depth: depth + 1, schema: branch });
      }
    }
  }

  if (Array.isArray(schema.anyOf)) {
    const branchMatched = schema.anyOf.some((branch) => {
      if (!isRecord(branch)) {
        return false;
      }
      const probe: ToolValidationIssue[] = [];
      validateNode({
        ...input,
        depth: depth + 1,
        issues: probe,
        schema: branch,
      });
      return probe.length === 0;
    });
    if (!branchMatched) {
      issues.push({
        code: "ANY_OF_MISMATCH",
        message: `Value at ${path} does not match any allowed schema branch.`,
        path,
      });
      return;
    }
  }

  if (Array.isArray(schema.oneOf)) {
    let matches = 0;
    for (const branch of schema.oneOf) {
      if (!isRecord(branch)) {
        continue;
      }
      const probe: ToolValidationIssue[] = [];
      validateNode({
        ...input,
        depth: depth + 1,
        issues: probe,
        schema: branch,
      });
      if (probe.length === 0) {
        matches += 1;
      }
    }
    if (matches !== 1) {
      issues.push({
        code: "ONE_OF_MISMATCH",
        message:
          matches === 0
            ? `Value at ${path} must match one allowed schema branch.`
            : `Value at ${path} matched ${matches} branches of oneOf; exactly 1 is required.`,
        path,
      });
      return;
    }
  }

  if (Object.hasOwn(schema, "const") && !jsonDeepEqual(value, schema.const)) {
    issues.push({
      code: "CONST_MISMATCH",
      message: `Value at ${path} must equal ${JSON.stringify(schema.const)}.`,
      path,
    });
    return;
  }

  if (Array.isArray(schema.enum)) {
    const allowed = schema.enum;
    if (!allowed.some((candidate) => jsonDeepEqual(value, candidate))) {
      const preview = allowed
        .slice(0, 12)
        .map((item) => JSON.stringify(item))
        .join(", ");
      const suffix = allowed.length > 12 ? ", ..." : "";
      issues.push({
        code: "ENUM_MISMATCH",
        message: `Invalid value at ${path}. Allowed values: ${preview}${suffix}.`,
        path,
      });
      return;
    }
  }

  const allowedTypes = normalizeSchemaTypes(schema.type, schema.nullable);
  if (allowedTypes && !matchesAnyType(value, allowedTypes)) {
    issues.push({
      code: "TYPE_MISMATCH",
      message: `Expected ${allowedTypes.join(" | ")} at ${path}, received ${describeValueType(value)}.`,
      path,
    });
    return;
  }

  if (typeof value === "string") {
    validateStringConstraints(schema, value, path, maxPatternLength, issues);
    return;
  }
  if (typeof value === "number") {
    validateNumberConstraints(schema, value, path, issues);
    return;
  }
  if (Array.isArray(value)) {
    validateArrayConstraints({ ...input, schema, value });
    return;
  }
  if (isRecord(value)) {
    validateObjectConstraints({ ...input, schema, value });
  }
}

function validateStringConstraints(
  schema: Record<string, unknown>,
  value: string,
  path: string,
  maxPatternLength: number,
  issues: ToolValidationIssue[]
): void {
  const length = Array.from(value).length;
  if (typeof schema.minLength === "number" && length < schema.minLength) {
    issues.push({
      code: "MIN_LENGTH",
      message: `String at ${path} must be at least ${schema.minLength} character(s) long.`,
      path,
    });
  }
  if (typeof schema.maxLength === "number" && length > schema.maxLength) {
    issues.push({
      code: "MAX_LENGTH",
      message: `String at ${path} must be at most ${schema.maxLength} character(s) long.`,
      path,
    });
  }
  if (
    typeof schema.pattern === "string" &&
    !isUnsafeRegexPattern(schema.pattern, maxPatternLength)
  ) {
    const regex = new RegExp(schema.pattern);
    if (!regex.test(value)) {
      issues.push({
        code: "PATTERN_MISMATCH",
        message: `String at ${path} must match pattern /${schema.pattern}/.`,
        path,
      });
    }
  }
  if (
    typeof schema.format === "string" &&
    !matchesFormat(schema.format, value)
  ) {
    issues.push({
      code: "FORMAT_MISMATCH",
      message: `String at ${path} must be a valid ${schema.format}.`,
      path,
    });
  }
}

function validateNumberConstraints(
  schema: Record<string, unknown>,
  value: number,
  path: string,
  issues: ToolValidationIssue[]
): void {
  if (!Number.isFinite(value)) {
    issues.push({
      code: "TYPE_MISMATCH",
      message: `Number at ${path} must be finite.`,
      path,
    });
    return;
  }
  if (typeof schema.minimum === "number" && value < schema.minimum) {
    issues.push({
      code: "MINIMUM",
      message: `Number at ${path} must be >= ${schema.minimum}.`,
      path,
    });
  }
  if (typeof schema.maximum === "number" && value > schema.maximum) {
    issues.push({
      code: "MAXIMUM",
      message: `Number at ${path} must be <= ${schema.maximum}.`,
      path,
    });
  }
  if (
    typeof schema.exclusiveMinimum === "number" &&
    value <= schema.exclusiveMinimum
  ) {
    issues.push({
      code: "EXCLUSIVE_MINIMUM",
      message: `Number at ${path} must be > ${schema.exclusiveMinimum}.`,
      path,
    });
  }
  if (
    typeof schema.exclusiveMaximum === "number" &&
    value >= schema.exclusiveMaximum
  ) {
    issues.push({
      code: "EXCLUSIVE_MAXIMUM",
      message: `Number at ${path} must be < ${schema.exclusiveMaximum}.`,
      path,
    });
  }
  if (typeof schema.multipleOf === "number" && schema.multipleOf > 0) {
    const quotient = value / schema.multipleOf;
    if (Math.abs(quotient - Math.round(quotient)) > 1e-9) {
      issues.push({
        code: "MULTIPLE_OF",
        message: `Number at ${path} must be a multiple of ${schema.multipleOf}.`,
        path,
      });
    }
  }
}

function validateArrayConstraints(
  input: ValidateNodeInput & { readonly value: readonly unknown[] }
): void {
  const { depth, issues, path, schema, value } = input;
  if (typeof schema.minItems === "number" && value.length < schema.minItems) {
    issues.push({
      code: "MIN_ITEMS",
      message: `Array at ${path} must contain at least ${schema.minItems} item(s).`,
      path,
    });
  }
  if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
    issues.push({
      code: "MAX_ITEMS",
      message: `Array at ${path} must contain at most ${schema.maxItems} item(s).`,
      path,
    });
  }
  if (schema.uniqueItems === true) {
    for (let left = 0; left < value.length; left += 1) {
      for (let right = left + 1; right < value.length; right += 1) {
        if (jsonDeepEqual(value[left], value[right])) {
          issues.push({
            code: "UNIQUE_ITEMS",
            message: `Array at ${path} must contain unique items.`,
            path,
          });
          left = value.length;
          break;
        }
      }
    }
  }
  if (isRecord(schema.items)) {
    for (let index = 0; index < value.length; index += 1) {
      validateNode({
        ...input,
        depth: depth + 1,
        path: `${path}[${index}]`,
        schema: schema.items,
        value: value[index],
      });
    }
  }
}

function formatAdditionalPropertyHint(
  key: string,
  knownKeys: readonly string[]
): string {
  if (knownKeys.length === 0) {
    return "This object takes no arguments ({}).";
  }
  const suggestion = findClosestPropertyName(key, knownKeys);
  if (suggestion) {
    return `Did you mean "${suggestion}"? Allowed keys: ${knownKeys.join(", ")}.`;
  }
  return `Allowed keys: ${knownKeys.join(", ")}.`;
}

function validateObjectEntry(
  input: ValidateNodeInput & { readonly value: Record<string, unknown> },
  properties: Record<string, unknown>,
  knownKeys: readonly string[],
  key: string,
  entry: unknown
): void {
  const { depth, issues, path, schema } = input;
  if (Object.hasOwn(properties, key)) {
    const propertySchema = properties[key];
    if (isRecord(propertySchema)) {
      validateNode({
        ...input,
        depth: depth + 1,
        path: `${path}.${key}`,
        schema: propertySchema,
        value: entry,
      });
    }
    return;
  }

  if (schema.additionalProperties === false) {
    const safeKey = sanitizeUntrustedToolText(key);
    issues.push({
      code: "ADDITIONAL_PROPERTY",
      message: `Unexpected property "${safeKey}" at ${path}. ${formatAdditionalPropertyHint(key, knownKeys)}`,
      path: `${path}.${safeKey}`,
    });
    return;
  }

  if (isRecord(schema.additionalProperties)) {
    validateNode({
      ...input,
      depth: depth + 1,
      path: `${path}.${sanitizeUntrustedToolText(key)}`,
      schema: schema.additionalProperties,
      value: entry,
    });
  }
}

function validateObjectConstraints(
  input: ValidateNodeInput & { readonly value: Record<string, unknown> }
): void {
  const { issues, path, schema, value } = input;
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const knownKeys = Object.keys(properties);
  const required = Array.isArray(schema.required)
    ? schema.required.filter((item): item is string => typeof item === "string")
    : [];

  for (const field of required) {
    if (!Object.hasOwn(value, field) || value[field] === undefined) {
      issues.push({
        code: "REQUIRED_FIELD",
        message: `Missing required field "${field}" at ${path}.`,
        path: `${path}.${field}`,
      });
    }
  }

  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) {
      validateObjectEntry(input, properties, knownKeys, key, entry);
    }
  }
}

function resolveLocalRef(
  rootSchema: Record<string, unknown>,
  ref: string
): Record<string, unknown> | undefined {
  if (!ref.startsWith("#/")) {
    return;
  }
  const segments = ref
    .slice(2)
    .split("/")
    .map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"));
  let current: unknown = rootSchema;
  for (const segment of segments) {
    if (!(isRecord(current) && Object.hasOwn(current, segment))) {
      return;
    }
    current = current[segment];
  }
  return isRecord(current) ? current : undefined;
}

function normalizeSchemaTypes(
  typeField: unknown,
  nullableField: unknown
): readonly string[] | undefined {
  const types: string[] = [];
  if (typeof typeField === "string") {
    types.push(typeField);
  } else if (Array.isArray(typeField)) {
    for (const item of typeField) {
      if (typeof item === "string") {
        types.push(item);
      }
    }
  } else {
    return;
  }
  if (nullableField === true && !types.includes("null")) {
    types.push("null");
  }
  return types;
}

function matchesAnyType(
  value: unknown,
  allowedTypes: readonly string[]
): boolean {
  return allowedTypes.some((type) => {
    switch (type) {
      case "null":
        return value === null;
      case "boolean":
        return typeof value === "boolean";
      case "string":
        return typeof value === "string";
      case "number":
        return typeof value === "number" && Number.isFinite(value);
      case "integer":
        return typeof value === "number" && Number.isInteger(value);
      case "array":
        return Array.isArray(value);
      case "object":
        return isRecord(value) && !Array.isArray(value);
      default:
        return false;
    }
  });
}

function describeValueType(value: unknown): string {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return "array";
  }
  if (typeof value === "number") {
    return Number.isInteger(value) ? "integer" : "number";
  }
  return typeof value;
}

function isValidEmailFormat(value: string): boolean {
  if (
    value.length === 0 ||
    value.length > MAX_EMAIL_LENGTH ||
    WHITESPACE_PATTERN.test(value)
  ) {
    return false;
  }
  const atIndex = value.indexOf("@");
  if (atIndex <= 0 || atIndex !== value.lastIndexOf("@")) {
    return false;
  }
  const localPart = value.slice(0, atIndex);
  const domainPart = value.slice(atIndex + 1);
  if (
    localPart.length > MAX_EMAIL_LOCAL_LENGTH ||
    domainPart.length < 3 ||
    !domainPart.includes(".")
  ) {
    return false;
  }
  return domainPart.split(".").every((label) => label.length > 0);
}

function matchesFormat(format: string, value: string): boolean {
  switch (format) {
    case "date":
      return (
        DATE_PATTERN.test(value) &&
        !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
      );
    case "time":
      return TIME_PATTERN.test(value);
    case "date-time":
      return DATE_TIME_PATTERN.test(value) && !Number.isNaN(Date.parse(value));
    case "email":
      return isValidEmailFormat(value);
    case "uuid":
      return UUID_PATTERN.test(value);
    case "ipv4":
      return IPV4_PATTERN.test(value);
    case "ipv6":
      return IPV6_PATTERN.test(value) && value.includes(":");
    case "hostname":
      return HOSTNAME_PATTERN.test(value);
    default:
      return true;
  }
}

function jsonDeepEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true;
  }
  if (
    typeof left !== typeof right ||
    left === null ||
    right === null ||
    typeof left !== "object"
  ) {
    return false;
  }
  if (Array.isArray(left) !== Array.isArray(right)) {
    return false;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((item, index) => jsonDeepEqual(item, right[index]))
    );
  }
  const leftKeys = Object.keys(left as Record<string, unknown>);
  const rightKeys = Object.keys(right as Record<string, unknown>);
  if (leftKeys.length !== rightKeys.length) {
    return false;
  }
  return leftKeys.every(
    (key) =>
      Object.hasOwn(right as Record<string, unknown>, key) &&
      jsonDeepEqual(
        (left as Record<string, unknown>)[key],
        (right as Record<string, unknown>)[key]
      )
  );
}

function buildRecoveryHint(issues: readonly ToolValidationIssue[]): string {
  const first = issues[0];
  if (!first) {
    return "Correct the tool arguments to match the declared schema and retry.";
  }
  if (issues.length === 1) {
    return `Fix ${first.path} (${first.message}) and retry the tool call.`;
  }
  const paths = Array.from(new Set(issues.map((issue) => issue.path)))
    .slice(0, 4)
    .join(", ");
  return `Fix ${issues.length} validation errors at ${paths} to match the tool schema, then retry.`;
}

function findClosestPropertyName(
  target: string,
  candidates: readonly string[]
): string | undefined {
  let best: string | undefined;
  let bestDistance = 3;
  const lowerTarget = target.toLowerCase();
  for (const candidate of candidates) {
    const distance = levenshtein(lowerTarget, candidate.toLowerCase());
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return best;
}

function levenshtein(left: string, right: string): number {
  const rows = left.length + 1;
  const cols = right.length + 1;
  const matrix: number[][] = Array.from({ length: rows }, (_, row) =>
    Array.from({ length: cols }, (_, col) => {
      if (row === 0) {
        return col;
      }
      if (col === 0) {
        return row;
      }
      return 0;
    })
  );
  for (let row = 1; row < rows; row += 1) {
    for (let col = 1; col < cols; col += 1) {
      const cost = left[row - 1] === right[col - 1] ? 0 : 1;
      const up = (matrix[row - 1]?.[col] ?? 0) + 1;
      const back = (matrix[row]?.[col - 1] ?? 0) + 1;
      const diag = (matrix[row - 1]?.[col - 1] ?? 0) + cost;
      const currentRow = matrix[row];
      if (currentRow) {
        currentRow[col] = Math.min(up, back, diag);
      }
    }
  }
  return matrix[left.length]?.[right.length] ?? Number.POSITIVE_INFINITY;
}
