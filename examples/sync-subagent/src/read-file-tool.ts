import { readFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { jsonSchema, tool } from "ai";

const fixturesRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../fixtures"
);

interface ReadFileInput {
  readonly path: string;
}

export function createReadFileTool() {
  return tool<ReadFileInput, string, Record<string, unknown>>({
    description:
      "Read a UTF-8 text file from the example fixtures/kb knowledge base. Use this when answering questions grounded in local knowledge-base markdown documents. Do not use this to access files outside fixtures/ or write files. Returns the full UTF-8 file contents as a string. Read-only; rejects paths escaping fixtures/.",
    execute: async ({ path }) => {
      const resolvedPath = resolve(fixturesRoot, path);
      const insideFixtures =
        resolvedPath === fixturesRoot ||
        resolvedPath.startsWith(`${fixturesRoot}${sep}`);
      if (!insideFixtures) {
        throw new Error("Path must stay inside the fixtures directory.");
      }

      return await readFile(resolvedPath, "utf8");
    },
    inputSchema: jsonSchema<ReadFileInput>({
      additionalProperties: false,
      properties: {
        path: {
          type: "string",
          minLength: 1,
          description:
            'Relative path below fixtures/, for example "kb/pricing.md".',
        },
      },
      required: ["path"],
      type: "object",
    }),
  });
}
