import type { AgentHost, TurnStatus } from "@minpeter/pss-runtime/execution";
import { jsonSchema, tool } from "ai";
import { readDurableBackgroundDelegationState } from "./background-delegation";
import { readerChildName } from "./delegate-tool";

interface BackgroundOutputInput {
  readonly task_id: string;
}

export function createBackgroundOutputTool({
  executionHost,
  ownerNamespace,
  parentThreadKey,
}: {
  readonly executionHost: AgentHost;
  readonly ownerNamespace: string;
  readonly parentThreadKey: string;
}) {
  return tool<BackgroundOutputInput, unknown, Record<string, unknown>>({
    description:
      "Retrieve the current status and stored output of a background reader task by task_id. Use this after receiving a completion notification for a task launched by delegate_to_reader. Do not use this to start a new delegation; use delegate_to_reader instead. Returns { task_id, subagent, status, result }. Read-only; rejects tasks owned by another thread or namespace.",
    execute: async ({ task_id }) => {
      const record = await executionHost.store.turns.get(
        `background:${task_id}`
      );
      if (!record || record.publicTaskId !== task_id) {
        throw new Error(`Unknown background task ${task_id}.`);
      }
      const checkpoint = await executionHost.store.checkpoints.latest(
        record.runId
      );
      const state = readDurableBackgroundDelegationState(checkpoint);
      if (
        record.ownerNamespace !== ownerNamespace ||
        state?.parentThreadKey !== parentThreadKey ||
        state.subagent !== readerChildName
      ) {
        throw new Error(`I don't have access to background job ${task_id}.`);
      }

      return {
        result: record.output,
        status: normalizeStatus(record.status),
        subagent: readerChildName,
        task_id,
      };
    },
    inputSchema: jsonSchema<BackgroundOutputInput>({
      additionalProperties: false,
      properties: {
        task_id: {
          description:
            "Opaque background task identifier returned by delegate_to_reader.",
          minLength: 1,
          type: "string",
        },
      },
      required: ["task_id"],
      type: "object",
    }),
  });
}

function normalizeStatus(status: TurnStatus): string {
  if (status === "completed" || status === "cancelled" || status === "error") {
    return status;
  }

  if (status === "running" || status === "leased") {
    return "running";
  }

  return "pending";
}
