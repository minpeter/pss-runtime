import { type Agent, createAgent } from "@minpeter/pss-runtime";
import { parentThreadNamespace } from "@minpeter/pss-runtime/namespace";
import type { LanguageModel } from "ai";
import { createConversationHooks } from "./conversation-hooks";
import { createDelegateToReaderTool } from "./delegate-tool";
import { createReadFileTool } from "./read-file-tool";

export async function createReaderAgent(model: LanguageModel) {
  return await createAgent({
    instructions:
      "Read documents in fixtures/kb/ with read_file. Read only files relevant to the request, and always cite the source file paths in your response.",
    model,
    namespace: "reader",
    tools: {
      read_file: createReadFileTool(),
    },
  });
}

export async function createCoordinatorAgent(
  model: LanguageModel,
  options: {
    readonly readerAgent: Agent;
    readonly threadKey: string;
  }
) {
  const coordinatorNamespace = "coordinator";

  return await createAgent({
    instructions:
      "Coordinate the conversation. Delegate knowledge-base lookups to the reader agent with delegate_to_reader and forward the file paths cited by the reader to the user.",
    model,
    namespace: coordinatorNamespace,
    hooks: createConversationHooks(),
    tools: {
      delegate_to_reader: createDelegateToReaderTool({
        description:
          "Delegate a knowledge-base lookup synchronously to the reader agent and wait for its answer. Use this when the user asks a question that requires reading fixtures/kb documents. Do not use this for general replies that need no fixture lookup. Returns { result, subagent, text } with the reader's cited answer. Blocks until the reader finishes or aborts.",
        parentAgentNamespace: parentThreadNamespace(
          coordinatorNamespace,
          options.threadKey
        ),
        parentThreadKey: options.threadKey,
        readerAgent: options.readerAgent,
      }),
    },
  });
}
