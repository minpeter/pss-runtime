import { isIPv6 } from "node:net";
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
  | {
      readonly ok: true;
      readonly value: T;
      readonly warnings?: readonly ToolValidationIssue[];
    }
  | {
      readonly error: ActionableToolErrorPayload;
      readonly issues: readonly ToolValidationIssue[];
      readonly ok: false;
      readonly warnings?: readonly ToolValidationIssue[];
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
const MAX_LEVENSHTEIN_KEY_LENGTH = 64;
const HEX_BYTE_PATTERN = /^[0-9a-fA-F]{2}$/;
const HEX_WORD_PATTERN = /^[0-9a-fA-F]{4}$/;
const BRACE_QUANTIFIER_PATTERN = /^\{(\d+)(?:,(\d*))?\}/;

const MAX_BOUNDED_QUANTIFIER_POLYNOMIAL = 20;

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_PATTERN =
  /^(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/;
const DATE_TIME_PATTERN = /^(\d{4}-\d{2}-\d{2})[Tt ](.+)$/;
const MAX_EMAIL_LENGTH = 254;
const MAX_EMAIL_LOCAL_LENGTH = 64;
const WHITESPACE_PATTERN = /\s/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IPV4_PATTERN =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const HOSTNAME_PATTERN =
  /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
const PROTOTYPE_SENSITIVE_SEGMENTS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);
const OVERLAP_SAMPLE_CHARS = [
  "a",
  "Z",
  "0",
  "_",
  " ",
  "\t",
  "-",
  "/",
  ".",
  ":",
  "@",
  "!",
  "é",
  "한",
] as const;

interface ParsedQuantifier {
  readonly end: number;
  readonly isRepeating: boolean;
  readonly isVariable: boolean;
  readonly max: number;
  readonly min: number;
}

interface ParsedRegexAtom {
  readonly atom: string;
  readonly end: number;
  readonly literalChar?: string;
}

function compileRegexWithUnicodeFallback(pattern: string): RegExp | undefined {
  try {
    return new RegExp(pattern, "u");
  } catch {
    try {
      return new RegExp(pattern);
    } catch {
      return;
    }
  }
}

function parseRegexQuantifier(
  pattern: string,
  index: number
): ParsedQuantifier | undefined {
  if (index >= pattern.length) {
    return;
  }
  const ch = pattern.charAt(index);
  let min: number;
  let max: number;
  let end = index;

  if (ch === "*") {
    min = 0;
    max = Number.POSITIVE_INFINITY;
  } else if (ch === "+") {
    min = 1;
    max = Number.POSITIVE_INFINITY;
  } else if (ch === "?") {
    min = 0;
    max = 1;
  } else if (ch === "{") {
    const match = BRACE_QUANTIFIER_PATTERN.exec(pattern.slice(index));
    if (!match) {
      return;
    }
    min = Number(match[1]);
    if (match[2] === undefined) {
      max = min;
    } else {
      max = match[2] === "" ? Number.POSITIVE_INFINITY : Number(match[2]);
    }
    end = index + match[0].length - 1;
  } else {
    return;
  }

  if (pattern.charAt(end + 1) === "?") {
    end += 1;
  }
  return {
    end,
    isRepeating: max > 1,
    isVariable: min !== max,
    max,
    min,
  };
}

function readGroupPrefixEnd(pattern: string, groupStart: number): number {
  if (pattern.charAt(groupStart + 1) !== "?") {
    return groupStart;
  }
  const prefix = pattern.charAt(groupStart + 2);
  if (prefix === ":" || prefix === "=" || prefix === "!") {
    return groupStart + 2;
  }
  if (prefix === "<") {
    const next = pattern.charAt(groupStart + 3);
    if (next === "=" || next === "!") {
      return groupStart + 3;
    }
    const nameEnd = pattern.indexOf(">", groupStart + 3);
    if (nameEnd !== -1) {
      return nameEnd;
    }
  }
  return groupStart;
}

function findCharClassEnd(pattern: string, start: number): number {
  let escaped = false;
  for (let index = start + 1; index < pattern.length; index += 1) {
    const ch = pattern.charAt(index);
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === "]") {
      return index;
    }
  }
  return -1;
}

function readEscapedAtom(
  pattern: string,
  index: number
): ParsedRegexAtom | undefined {
  if (index + 1 >= pattern.length) {
    return;
  }
  const next = pattern.charAt(index + 1);
  if (
    (next === "p" || next === "P" || next === "u") &&
    pattern.charAt(index + 2) === "{"
  ) {
    const close = pattern.indexOf("}", index + 3);
    if (close !== -1) {
      return {
        atom: pattern.slice(index, close + 1),
        end: close,
      };
    }
  }
  if (next === "x" && index + 3 < pattern.length) {
    const hex = pattern.slice(index + 2, index + 4);
    if (HEX_BYTE_PATTERN.test(hex)) {
      return {
        atom: pattern.slice(index, index + 4),
        end: index + 3,
        literalChar: String.fromCharCode(Number.parseInt(hex, 16)),
      };
    }
  }
  if (next === "u" && index + 5 < pattern.length) {
    const hex = pattern.slice(index + 2, index + 6);
    if (HEX_WORD_PATTERN.test(hex)) {
      return {
        atom: pattern.slice(index, index + 6),
        end: index + 5,
        literalChar: String.fromCharCode(Number.parseInt(hex, 16)),
      };
    }
  }
  const isShorthandClass = "dDsSwWbB".includes(next);
  const literalMap: Record<string, string> = {
    f: "\f",
    n: "\n",
    r: "\r",
    t: "\t",
    v: "\v",
  };
  return {
    atom: pattern.slice(index, index + 2),
    end: index + 1,
    ...(isShorthandClass ? {} : { literalChar: literalMap[next] ?? next }),
  };
}

function readAtom(pattern: string, index: number): ParsedRegexAtom | undefined {
  const ch = pattern.charAt(index);
  if (ch === "\\") {
    return readEscapedAtom(pattern, index);
  }
  if (ch === "[") {
    const classEnd = findCharClassEnd(pattern, index);
    if (classEnd === -1) {
      return;
    }
    return { atom: pattern.slice(index, classEnd + 1), end: classEnd };
  }
  if (ch === "(" || ch === ")" || ch === "|" || ch === "^" || ch === "$") {
    return;
  }
  if (ch === ".") {
    return { atom: ".", end: index };
  }
  return { atom: ch, end: index, literalChar: ch };
}

function atomCanMatchChar(atom: ParsedRegexAtom, ch: string): boolean {
  if (atom.atom === ".") {
    return ch !== "\n" && ch !== "\r";
  }
  if (atom.literalChar !== undefined) {
    return atom.literalChar === ch;
  }
  const compiled = compileRegexWithUnicodeFallback(`^(?:${atom.atom})$`);
  return compiled ? compiled.test(ch) : true;
}

function atomsCanOverlap(
  left: ParsedRegexAtom,
  right: ParsedRegexAtom
): boolean {
  if (left.atom === right.atom || left.atom === "." || right.atom === ".") {
    return true;
  }
  if (left.literalChar !== undefined) {
    return atomCanMatchChar(right, left.literalChar);
  }
  if (right.literalChar !== undefined) {
    return atomCanMatchChar(left, right.literalChar);
  }
  const leftRe = compileRegexWithUnicodeFallback(`^(?:${left.atom})$`);
  const rightRe = compileRegexWithUnicodeFallback(`^(?:${right.atom})$`);
  if (!(leftRe && rightRe)) {
    return true;
  }
  return OVERLAP_SAMPLE_CHARS.some(
    (sample) => leftRe.test(sample) && rightRe.test(sample)
  );
}

/**
 * Checks whether a quantified group body (with no alternation or nested groups)
 * starts with a mandatory literal delimiter disjoint from every subsequent atom,
 * with at most one quantified atom (for example `-[a-z0-9]+` in slug patterns).
 */
function isSafeDelimitedGroupBody(body: string): boolean {
  if (body.length === 0) {
    return false;
  }
  const tokens: Array<{
    readonly atom: ParsedRegexAtom;
    readonly quantified: boolean;
  }> = [];
  for (let index = 0; index < body.length; index += 1) {
    const atom = readAtom(body, index);
    if (!atom) {
      return false;
    }
    const quant = parseRegexQuantifier(body, atom.end + 1);
    tokens.push({ atom, quantified: quant !== undefined });
    index = quant ? quant.end : atom.end;
  }
  const first = tokens[0];
  if (!first || first.quantified || first.atom.literalChar === undefined) {
    return false;
  }
  if (tokens.length < 2) {
    return false;
  }
  const delimiter = first.atom.literalChar;
  let quantifiedCount = 0;
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token) {
      return false;
    }
    if (token.quantified) {
      quantifiedCount += 1;
    }
    if (atomCanMatchChar(token.atom, delimiter)) {
      return false;
    }
  }
  return quantifiedCount === 1;
}

function hasBackreference(pattern: string): boolean {
  let escaped = false;
  let inCharClass = false;
  for (let index = 0; index < pattern.length; index += 1) {
    const ch = pattern.charAt(index);
    if (escaped) {
      if (
        !inCharClass &&
        ((ch >= "1" && ch <= "9") ||
          (ch === "k" && pattern.charAt(index + 1) === "<"))
      ) {
        return true;
      }
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === "[" && !inCharClass) {
      inCharClass = true;
    } else if (ch === "]" && inCharClass) {
      inCharClass = false;
    }
  }
  return false;
}

interface RegexGroupFrame {
  readonly bodyStart: number;
  hasAlternation: boolean;
  hasNestedGroup: boolean;
  hasQuantifier: boolean;
}

function recordTrailingQuantifier(
  pattern: string,
  endIndex: number,
  stack: readonly RegexGroupFrame[]
): number {
  const quant = parseRegexQuantifier(pattern, endIndex + 1);
  if (!quant) {
    return endIndex;
  }
  const frame = stack.at(-1);
  if (frame && (quant.isVariable || quant.isRepeating)) {
    frame.hasQuantifier = true;
  }
  return quant.end;
}

function closeGroupFrame(
  pattern: string,
  closeIndex: number,
  stack: RegexGroupFrame[]
): { readonly nextIndex: number; readonly unsafe: boolean } {
  const closed = stack.pop();
  if (!closed) {
    return { nextIndex: closeIndex, unsafe: false };
  }
  const parent = stack.at(-1);
  const quant = parseRegexQuantifier(pattern, closeIndex + 1);
  if (quant?.isRepeating) {
    const body = pattern.slice(closed.bodyStart, closeIndex);
    const safeDelimited =
      !(closed.hasAlternation || closed.hasNestedGroup) &&
      isSafeDelimitedGroupBody(body);
    if (!safeDelimited && (closed.hasAlternation || closed.hasQuantifier)) {
      return { nextIndex: closeIndex, unsafe: true };
    }
    if (parent) {
      parent.hasNestedGroup = true;
      parent.hasQuantifier = true;
    }
    return { nextIndex: quant.end, unsafe: false };
  }
  if (parent) {
    parent.hasNestedGroup = true;
    parent.hasAlternation = parent.hasAlternation || closed.hasAlternation;
    parent.hasQuantifier =
      parent.hasQuantifier ||
      closed.hasQuantifier ||
      Boolean(quant?.isVariable);
  }
  return { nextIndex: quant ? quant.end : closeIndex, unsafe: false };
}

function stepNestedQuantifierToken(
  pattern: string,
  index: number,
  stack: RegexGroupFrame[]
): {
  readonly abort?: boolean;
  readonly nextIndex: number;
  readonly unsafe?: boolean;
} {
  const ch = pattern.charAt(index);
  if (ch === "\\") {
    const escaped = readEscapedAtom(pattern, index);
    return {
      nextIndex: recordTrailingQuantifier(
        pattern,
        escaped ? escaped.end : index + 1,
        stack
      ),
    };
  }
  if (ch === "[") {
    const classEnd = findCharClassEnd(pattern, index);
    if (classEnd === -1) {
      return { abort: true, nextIndex: index };
    }
    return { nextIndex: recordTrailingQuantifier(pattern, classEnd, stack) };
  }
  if (ch === "(") {
    const prefixEnd = readGroupPrefixEnd(pattern, index);
    stack.push({
      bodyStart: prefixEnd + 1,
      hasAlternation: false,
      hasNestedGroup: false,
      hasQuantifier: false,
    });
    return { nextIndex: prefixEnd };
  }
  if (ch === ")" && stack.length > 0) {
    return closeGroupFrame(pattern, index, stack);
  }
  if (ch === "|") {
    const frame = stack.at(-1);
    if (frame) {
      frame.hasAlternation = true;
    }
    return { nextIndex: index };
  }
  return { nextIndex: recordTrailingQuantifier(pattern, index, stack) };
}

function hasNestedQuantifierOrAlternationRisk(pattern: string): boolean {
  const stack: RegexGroupFrame[] = [];
  for (let index = 0; index < pattern.length; index += 1) {
    const step = stepNestedQuantifierToken(pattern, index, stack);
    if (step.unsafe) {
      return true;
    }
    if (step.abort) {
      return false;
    }
    index = step.nextIndex;
  }
  return false;
}

function stepGroupBoundaryForAdjacentScan(
  pattern: string,
  index: number,
  prevStack: Array<ParsedRegexAtom | undefined>
): number | undefined {
  const ch = pattern.charAt(index);
  if (ch === "(") {
    prevStack[prevStack.length - 1] = undefined;
    prevStack.push(undefined);
    return readGroupPrefixEnd(pattern, index);
  }
  if (ch === ")") {
    if (prevStack.length > 1) {
      prevStack.pop();
    }
    prevStack[prevStack.length - 1] = undefined;
    const quant = parseRegexQuantifier(pattern, index + 1);
    return quant ? quant.end : index;
  }
  if (ch === "|" || ch === "^" || ch === "$") {
    prevStack[prevStack.length - 1] = undefined;
    return index;
  }
  return;
}

function hasAdjacentPolynomialQuantifiers(pattern: string): boolean {
  const prevStack: Array<ParsedRegexAtom | undefined> = [undefined];
  for (let index = 0; index < pattern.length; index += 1) {
    const boundaryEnd = stepGroupBoundaryForAdjacentScan(
      pattern,
      index,
      prevStack
    );
    if (boundaryEnd !== undefined) {
      index = boundaryEnd;
      continue;
    }
    const atom = readAtom(pattern, index);
    if (!atom) {
      prevStack[prevStack.length - 1] = undefined;
      continue;
    }
    const quant = parseRegexQuantifier(pattern, atom.end + 1);
    if (quant?.isVariable && quant.max > MAX_BOUNDED_QUANTIFIER_POLYNOMIAL) {
      const previous = prevStack.at(-1);
      if (previous && atomsCanOverlap(previous, atom)) {
        return true;
      }
      prevStack[prevStack.length - 1] = atom;
      index = quant.end;
      continue;
    }
    prevStack[prevStack.length - 1] = undefined;
    index = quant ? quant.end : atom.end;
  }
  return false;
}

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
  return (
    hasBackreference(pattern) ||
    hasNestedQuantifierOrAlternationRisk(pattern) ||
    hasAdjacentPolynomialQuantifiers(pattern)
  );
}

/**
 * Validates tool arguments against a JSON Schema semantic source contract
 * before handler execution. Fails closed on external `$ref` URIs, oversized
 * schemas, or excessive nesting depth; skips unsafe regex patterns with a
 * warning rather than permanently blocking valid tool calls.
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
  const warnings: ToolValidationIssue[] = [];
  inspectSchemaSafety(
    schema,
    "$",
    0,
    maxDepth,
    maxPatternLength,
    securityIssues,
    warnings
  );
  if (securityIssues.length > 0) {
    return failValidation(
      securityIssues,
      "Remove external $ref URIs or excessive nesting from the schema.",
      false,
      undefined,
      warnings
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
    visitedRefs: new Set(),
    warnings,
  });

  if (issues.length === 0) {
    return {
      ok: true,
      value: value as T,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  }

  const primary = issues[0];
  const retryHint = buildRecoveryHint(issues);
  return failValidation(issues, retryHint, true, primary?.message, warnings);
}

function failValidation(
  issues: readonly ToolValidationIssue[],
  retryHint: string,
  retryable: boolean,
  summary?: string,
  warnings?: readonly ToolValidationIssue[]
): {
  readonly error: ActionableToolErrorPayload;
  readonly issues: readonly ToolValidationIssue[];
  readonly ok: false;
  readonly warnings?: readonly ToolValidationIssue[];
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
    ...(warnings && warnings.length > 0 ? { warnings } : {}),
  };
}

function inspectPatternSafety(
  pattern: string,
  path: string,
  maxPatternLength: number,
  warnings: ToolValidationIssue[]
): void {
  if (isUnsafeRegexPattern(pattern, maxPatternLength)) {
    warnings.push({
      code: "UNSAFE_REGEX_PATTERN",
      message:
        "Schema pattern exceeds safety limits or may cause catastrophic backtracking; skipped at runtime.",
      path,
    });
    return;
  }
  if (!compileRegexWithUnicodeFallback(pattern)) {
    warnings.push({
      code: "INVALID_REGEX_PATTERN",
      message:
        "Schema pattern is not a valid regular expression; skipped at runtime.",
      path,
    });
  }
}

function inspectSchemaSafety(
  node: unknown,
  path: string,
  depth: number,
  maxDepth: number,
  maxPatternLength: number,
  issues: ToolValidationIssue[],
  warnings: ToolValidationIssue[]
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
  if (
    typeof node.$ref === "string" &&
    node.$ref !== "#" &&
    !node.$ref.startsWith("#/")
  ) {
    issues.push({
      code: "EXTERNAL_REF_FORBIDDEN",
      message: `External or non-local $ref "${sanitizeUntrustedToolText(node.$ref)}" is forbidden.`,
      path: `${path}.$ref`,
    });
  }
  if (typeof node.pattern === "string") {
    inspectPatternSafety(
      node.pattern,
      `${path}.pattern`,
      maxPatternLength,
      warnings
    );
  }
  if (isRecord(node.patternProperties)) {
    for (const pattern of Object.keys(node.patternProperties)) {
      inspectPatternSafety(
        pattern,
        `${path}.patternProperties.${sanitizeUntrustedToolText(pattern)}`,
        maxPatternLength,
        warnings
      );
    }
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
          issues,
          warnings
        );
      }
    } else if (isRecord(child)) {
      inspectSchemaSafety(
        child,
        `${path}.${key}`,
        depth + 1,
        maxDepth,
        maxPatternLength,
        issues,
        warnings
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
  readonly visitedRefs: ReadonlySet<string>;
  readonly warnings: ToolValidationIssue[];
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: JSON Schema keyword dispatch is clearer as one cohesive validator pass.
function validateNode(input: ValidateNodeInput): void {
  const {
    depth,
    issues,
    maxDepth,
    maxPatternLength,
    path,
    rootSchema,
    schema,
    value,
    visitedRefs,
  } = input;
  if (depth > maxDepth) {
    issues.push({
      code: "MAX_DEPTH_EXCEEDED",
      message: `Validation depth exceeded ${maxDepth} at ${path}.`,
      path,
    });
    return;
  }

  if (typeof schema.$ref === "string") {
    const ref = schema.$ref;
    if (visitedRefs.has(ref)) {
      issues.push({
        code: "CYCLIC_REF",
        message: `Cyclic local $ref "${sanitizeUntrustedToolText(ref)}" at ${path}.`,
        path,
      });
      return;
    }
    const resolved = resolveLocalRef(rootSchema, ref);
    if (!resolved) {
      issues.push({
        code: "UNRESOLVED_REF",
        message: `Unresolved local $ref "${sanitizeUntrustedToolText(ref)}" at ${path}.`,
        path,
      });
      return;
    }
    const nextVisited = new Set(visitedRefs);
    nextVisited.add(ref);
    validateNode({
      ...input,
      depth: depth + 1,
      schema: resolved,
      visitedRefs: nextVisited,
    });
    // Draft 2020-12: evaluate sibling keywords alongside $ref rather than ignoring them.
    const hasSiblingKeywords = Object.keys(schema).some(
      (key) => key !== "$ref"
    );
    if (!hasSiblingKeywords) {
      return;
    }
  }

  if (Array.isArray(schema.allOf)) {
    for (const branch of schema.allOf) {
      if (isRecord(branch)) {
        validateNode({
          ...input,
          depth: depth + 1,
          schema: branch,
          visitedRefs: new Set(),
        });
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
        visitedRefs: new Set(),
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
        visitedRefs: new Set(),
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

  if (schema.not !== undefined) {
    let matchedNot = false;
    if (schema.not === true) {
      matchedNot = true;
    } else if (isRecord(schema.not)) {
      const probe: ToolValidationIssue[] = [];
      validateNode({
        ...input,
        depth: depth + 1,
        issues: probe,
        schema: schema.not,
        visitedRefs: new Set(),
      });
      matchedNot = probe.length === 0;
    }
    if (matchedNot) {
      issues.push({
        code: "NOT_MISMATCH",
        message: `Value at ${path} must not match the forbidden schema.`,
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
    const regex = compileRegexWithUnicodeFallback(schema.pattern);
    if (regex && !regex.test(value)) {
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

function validatePrefixItems(
  input: ValidateNodeInput & { readonly value: readonly unknown[] },
  prefixItems: readonly unknown[]
): void {
  const { depth, issues, path, schema, value } = input;
  for (let index = 0; index < value.length; index += 1) {
    const itemPath = `${path}[${index}]`;
    const targetSchema =
      index < prefixItems.length ? prefixItems[index] : schema.items;
    if (targetSchema === false) {
      issues.push({
        code: "ADDITIONAL_ITEMS",
        message:
          index < prefixItems.length
            ? `Array item at ${itemPath} is disallowed by prefixItems.`
            : `Array at ${path} does not allow additional item at index ${index}.`,
        path: itemPath,
      });
    } else if (isRecord(targetSchema)) {
      validateNode({
        ...input,
        depth: depth + 1,
        path: itemPath,
        schema: targetSchema,
        value: value[index],
        visitedRefs: new Set(),
      });
    }
  }
}

function validateUniqueArrayEntries(
  value: readonly unknown[],
  path: string,
  issues: ToolValidationIssue[]
): void {
  for (let left = 0; left < value.length; left += 1) {
    for (let right = left + 1; right < value.length; right += 1) {
      if (jsonDeepEqual(value[left], value[right])) {
        issues.push({
          code: "UNIQUE_ITEMS",
          message: `Array at ${path} must contain unique items.`,
          path,
        });
        return;
      }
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
    validateUniqueArrayEntries(value, path, issues);
  }
  if (Array.isArray(schema.prefixItems)) {
    validatePrefixItems(input, schema.prefixItems);
    return;
  }
  if (schema.items === false && value.length > 0) {
    issues.push({
      code: "ADDITIONAL_ITEMS",
      message: `Array at ${path} must be empty.`,
      path: `${path}[0]`,
    });
    return;
  }
  if (isRecord(schema.items)) {
    for (let index = 0; index < value.length; index += 1) {
      validateNode({
        ...input,
        depth: depth + 1,
        path: `${path}[${index}]`,
        schema: schema.items,
        value: value[index],
        visitedRefs: new Set(),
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

function matchPatternPropertiesEntry(
  input: ValidateNodeInput & { readonly value: Record<string, unknown> },
  patternProperties: Record<string, unknown>,
  key: string,
  safeKey: string,
  entry: unknown
): boolean {
  const { depth, issues, maxPatternLength, path } = input;
  let matched = false;
  for (const [pattern, subSchema] of Object.entries(patternProperties)) {
    if (isUnsafeRegexPattern(pattern, maxPatternLength)) {
      continue;
    }
    const regex = compileRegexWithUnicodeFallback(pattern);
    if (!regex?.test(key)) {
      continue;
    }
    matched = true;
    if (subSchema === false) {
      issues.push({
        code: "ADDITIONAL_PROPERTY",
        message: `Property "${safeKey}" at ${path} is disallowed by patternProperties.`,
        path: `${path}.${safeKey}`,
      });
    } else if (isRecord(subSchema)) {
      validateNode({
        ...input,
        depth: depth + 1,
        path: `${path}.${safeKey}`,
        schema: subSchema,
        value: entry,
        visitedRefs: new Set(),
      });
    }
  }
  return matched;
}

function validateObjectEntry(
  input: ValidateNodeInput & { readonly value: Record<string, unknown> },
  properties: Record<string, unknown>,
  knownKeys: readonly string[],
  key: string,
  entry: unknown
): void {
  const { depth, issues, path, schema } = input;
  const safeKey = sanitizeUntrustedToolText(key);
  let matched = false;

  if (Object.hasOwn(properties, key)) {
    matched = true;
    const propertySchema = properties[key];
    if (isRecord(propertySchema)) {
      validateNode({
        ...input,
        depth: depth + 1,
        path: `${path}.${safeKey}`,
        schema: propertySchema,
        value: entry,
        visitedRefs: new Set(),
      });
    }
  }

  if (
    isRecord(schema.patternProperties) &&
    matchPatternPropertiesEntry(
      input,
      schema.patternProperties,
      key,
      safeKey,
      entry
    )
  ) {
    matched = true;
  }

  if (matched) {
    return;
  }

  if (schema.additionalProperties === false) {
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
      path: `${path}.${safeKey}`,
      schema: schema.additionalProperties,
      value: entry,
      visitedRefs: new Set(),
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
  const definedEntries = Object.entries(value).filter(
    ([, entry]) => entry !== undefined
  );

  if (
    typeof schema.minProperties === "number" &&
    definedEntries.length < schema.minProperties
  ) {
    issues.push({
      code: "MIN_PROPERTIES",
      message: `Object at ${path} must contain at least ${schema.minProperties} propert${schema.minProperties === 1 ? "y" : "ies"}.`,
      path,
    });
  }
  if (
    typeof schema.maxProperties === "number" &&
    definedEntries.length > schema.maxProperties
  ) {
    issues.push({
      code: "MAX_PROPERTIES",
      message: `Object at ${path} must contain at most ${schema.maxProperties} propert${schema.maxProperties === 1 ? "y" : "ies"}.`,
      path,
    });
  }

  for (const field of required) {
    if (!Object.hasOwn(value, field) || value[field] === undefined) {
      issues.push({
        code: "REQUIRED_FIELD",
        message: `Missing required field "${field}" at ${path}.`,
        path: `${path}.${field}`,
      });
    }
  }

  for (const [key, entry] of definedEntries) {
    validateObjectEntry(input, properties, knownKeys, key, entry);
  }
}

export function resolveLocalRef(
  rootSchema: Record<string, unknown>,
  ref: string
): Record<string, unknown> | undefined {
  if (ref === "#") {
    return rootSchema;
  }
  if (!ref.startsWith("#/")) {
    return;
  }
  const segments = ref
    .slice(2)
    .split("/")
    .map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"));
  let current: unknown = rootSchema;
  for (const segment of segments) {
    if (PROTOTYPE_SENSITIVE_SEGMENTS.has(segment)) {
      return;
    }
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) {
        return;
      }
      current = current[index];
      continue;
    }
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

function isValidCalendarDate(value: string): boolean {
  const match = DATE_PATTERN.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

function isValidRfc3339Time(value: string): boolean {
  const match = TIME_PATTERN.exec(value);
  if (!match) {
    return false;
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3]);
  if (hour > 23 || minute > 59 || second > 60) {
    return false;
  }
  if (match[4] !== undefined) {
    const tzHour = Number(match[5]);
    const tzMinute = Number(match[6]);
    if (tzHour > 23 || tzMinute > 59) {
      return false;
    }
  }
  return true;
}

function isValidRfc3339DateTime(value: string): boolean {
  const match = DATE_TIME_PATTERN.exec(value);
  if (!match) {
    return false;
  }
  const datePart = match[1];
  const timePart = match[2];
  return (
    datePart !== undefined &&
    timePart !== undefined &&
    isValidCalendarDate(datePart) &&
    isValidRfc3339Time(timePart)
  );
}

function matchesFormat(format: string, value: string): boolean {
  switch (format) {
    case "date":
      return isValidCalendarDate(value);
    case "time":
      return isValidRfc3339Time(value);
    case "date-time":
      return isValidRfc3339DateTime(value);
    case "email":
      return isValidEmailFormat(value);
    case "uuid":
      return UUID_PATTERN.test(value);
    case "ipv4":
      return IPV4_PATTERN.test(value);
    case "ipv6":
      return isIPv6(value);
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
  if (target.length === 0 || target.length > MAX_LEVENSHTEIN_KEY_LENGTH) {
    return;
  }
  let best: string | undefined;
  let bestDistance = 3;
  const lowerTarget = target.toLowerCase();
  for (const candidate of candidates) {
    if (
      candidate.length === 0 ||
      candidate.length > MAX_LEVENSHTEIN_KEY_LENGTH ||
      Math.abs(lowerTarget.length - candidate.length) >= bestDistance
    ) {
      continue;
    }
    const distance = levenshtein(
      lowerTarget,
      candidate.toLowerCase(),
      bestDistance - 1
    );
    if (distance < bestDistance) {
      bestDistance = distance;
      best = candidate;
    }
  }
  return best;
}

function levenshtein(left: string, right: string, maxDistance: number): number {
  let shorter = left;
  let longer = right;
  if (shorter.length > longer.length) {
    shorter = right;
    longer = left;
  }
  const shortLen = shorter.length;
  const longLen = longer.length;
  if (longLen - shortLen > maxDistance) {
    return maxDistance + 1;
  }

  let prev = new Uint16Array(shortLen + 1);
  let curr = new Uint16Array(shortLen + 1);
  for (let col = 0; col <= shortLen; col += 1) {
    prev[col] = col;
  }

  for (let row = 1; row <= longLen; row += 1) {
    curr[0] = row;
    let rowMin = row;
    const longChar = longer.charCodeAt(row - 1);
    for (let col = 1; col <= shortLen; col += 1) {
      const cost = longChar === shorter.charCodeAt(col - 1) ? 0 : 1;
      const deletion = (prev[col] ?? maxDistance + 1) + 1;
      const insertion = (curr[col - 1] ?? maxDistance + 1) + 1;
      const substitution = (prev[col - 1] ?? maxDistance + 1) + cost;
      const next = Math.min(deletion, insertion, substitution);
      curr[col] = next;
      if (next < rowMin) {
        rowMin = next;
      }
    }
    if (rowMin > maxDistance) {
      return maxDistance + 1;
    }
    const swap = prev;
    prev = curr;
    curr = swap;
  }

  return prev[shortLen] ?? maxDistance + 1;
}
