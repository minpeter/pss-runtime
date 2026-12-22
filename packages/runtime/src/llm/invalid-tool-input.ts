import { InvalidToolInputError, JSONParseError } from "ai";
import type { ModelStepStreamFinalResult } from "./model-step-stream";
import { SourceSchemaValidationError } from "./tool-schema-validator";

/** Only SDK-rejected calls qualify; executor error text is not evidence of rejection. */
export function normalizeInvalidToolResults({
  responseMessages,
  finalStep,
  finishReason,
  startedToolCalls,
}: Pick<
  ModelStepStreamFinalResult,
  "responseMessages" | "finalStep" | "finishReason"
> & {
  readonly startedToolCalls: readonly { id: string; toolName: string }[];
}): {
  readonly messages: ModelStepStreamFinalResult["responseMessages"];
  readonly rejectedOnly: boolean;
} {
  const calls = finalStep?.toolCalls ?? [];
  const assistantCalls = responseMessages.flatMap((message) =>
    message.role === "assistant" && typeof message.content !== "string"
      ? message.content.filter((part) => part.type === "tool-call")
      : []
  );
  const results = responseMessages.flatMap((message) =>
    message.role === "tool"
      ? message.content.filter((part) => part.type === "tool-result")
      : []
  );
  const rejected = new Map(
    calls.flatMap((call) => {
      if (
        !call.invalid ||
        call.providerExecuted ||
        !InvalidToolInputError.isInstance(call.error) ||
        calls.filter((candidate) => candidate.toolCallId === call.toolCallId)
          .length !== 1
      ) {
        return [];
      }
      const pairedCalls = assistantCalls.filter(
        (part) => part.toolCallId === call.toolCallId
      );
      const pairedResults = results.filter(
        (part) => part.toolCallId === call.toolCallId
      );
      if (
        pairedCalls.length !== 1 ||
        pairedCalls[0]?.toolName !== call.toolName ||
        pairedCalls[0]?.providerExecuted ||
        pairedResults.length !== 1 ||
        pairedResults[0]?.toolName !== call.toolName
      ) {
        return [];
      }
      return [[call.toolCallId, call] as const];
    })
  );
  const messages = responseMessages.map((message) =>
    rewriteRejectedToolMessage(message, rejected, finishReason)
  );
  return {
    messages,
    // A finalized rejection is feedback, not unfinished generation. A sibling
    // that only started streaming must not disappear behind that rejection.
    rejectedOnly:
      rejected.size > 0 &&
      rejected.size === calls.length &&
      assistantCalls.length === calls.length &&
      results.length === calls.length &&
      startedToolCalls.every(
        (start) =>
          rejected.get(start.id)?.toolName === start.toolName &&
          startedToolCalls.filter((candidate) => candidate.id === start.id)
            .length === 1
      ),
  };
}

type ResponseMessage = ModelStepStreamFinalResult["responseMessages"][number];
type RejectedToolCall = NonNullable<
  ModelStepStreamFinalResult["finalStep"]
>["toolCalls"][number];

function buildInvalidToolArgumentsValue(
  error: InvalidToolInputError,
  finishReason: ModelStepStreamFinalResult["finishReason"]
) {
  const malformedJson = JSONParseError.isInstance(error.cause);
  const sourceValidationError = findSourceSchemaValidationError(error.cause);

  let retryable = true;
  let retryHint =
    "Fix the required fields, types, and constraints to match the tool schema before retrying.";
  let message =
    "Tool arguments do not match the input schema. This tool was not executed. Correct the required fields and their types before submitting a new call. Do not invent overwrite hashes.";

  if (malformedJson) {
    retryHint =
      "Resend valid, complete JSON arguments (split large payloads into smaller calls if truncated).";
    message =
      "Tool arguments are invalid or incomplete JSON. This tool was not executed. If output was truncated, retry using smaller writes or edits; generating a long file in one call may exceed generation limits. Do not use incomplete content or invent overwrite hashes.";
  } else if (sourceValidationError) {
    retryable = sourceValidationError.retryable;
    retryHint = sourceValidationError.retryHint;
    message = `Tool arguments failed schema validation and the tool was not executed: ${sourceValidationError.message}`;
  }

  return {
    code: "INVALID_TOOL_ARGUMENTS",
    inputCharacters: error.toolInput.length,
    kind: malformedJson ? "json-parse" : "schema-validation",
    message,
    retry_hint: retryHint,
    retryable,
    ...(finishReason === "length" ? { finishReason } : {}),
  };
}

function rewriteRejectedToolMessage(
  message: ResponseMessage,
  rejected: ReadonlyMap<string, RejectedToolCall>,
  finishReason: ModelStepStreamFinalResult["finishReason"]
): ResponseMessage {
  if (message.role !== "tool") {
    return message;
  }
  return {
    ...message,
    content: message.content.map((part) => {
      if (part.type !== "tool-result") {
        return part;
      }
      const call = rejected.get(part.toolCallId);
      if (call === undefined || !InvalidToolInputError.isInstance(call.error)) {
        return part;
      }
      return {
        ...part,
        output: {
          type: "error-json" as const,
          value: buildInvalidToolArgumentsValue(call.error, finishReason),
        },
      };
    }),
  };
}

function findSourceSchemaValidationError(
  error: unknown
): SourceSchemaValidationError | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== undefined; depth += 1) {
    if (current instanceof SourceSchemaValidationError) {
      return current;
    }
    if (typeof current === "object" && current !== null && "cause" in current) {
      current = (current as { readonly cause?: unknown }).cause;
    } else {
      break;
    }
  }
  return;
}
