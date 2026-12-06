import type { MarkdownTheme } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PENDING_SPINNER_FRAMES } from "./pending-spinner";
import { BaseToolCallView } from "./tool-call-view";
import { TranscriptOwner } from "./transcript-owner";

const markdownTheme: MarkdownTheme = {
  heading: (t) => t,
  link: (t) => t,
  linkUrl: (t) => t,
  code: (t) => t,
  codeBlock: (t) => t,
  codeBlockBorder: (t) => t,
  quote: (t) => t,
  quoteBorder: (t) => t,
  hr: (t) => t,
  listBullet: (t) => t,
  bold: (t) => t,
  italic: (t) => t,
  strikethrough: (t) => t,
  underline: (t) => t,
};

const BRAILLE_SPINNER_GLYPHS = new RegExp(
  `[${PENDING_SPINNER_FRAMES.join("")}]`
);

describe("BaseToolCallView rendering", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const renderView = (view: BaseToolCallView): string =>
    view.render(120).join("\n");

  it("does not render an inline Executing indicator (moved to the foreground spinner)", () => {
    const view = new BaseToolCallView(
      "call_1",
      "shell_execute",
      markdownTheme,
      () => undefined
    );
    view.setFinalInput({ command: "ls -la" });

    expect(renderView(view)).not.toContain("Executing...");

    view.dispose();
  });

  it("renders tool input without leaving trailing blank lines", () => {
    const view = new BaseToolCallView(
      "call_2",
      "shell_execute",
      markdownTheme,
      () => undefined
    );
    view.setFinalInput({ command: "ls" });

    const lines = view.render(120);
    expect(lines.length).toBeGreaterThan(0);
    const lastLine = lines.at(-1) ?? "";
    expect(lastLine.trim().length).toBeGreaterThan(0);

    view.dispose();
  });

  it("renders tool output after it lands", () => {
    const view = new BaseToolCallView(
      "call_3",
      "shell_execute",
      markdownTheme,
      () => undefined
    );
    view.setFinalInput({ command: "ls" });
    view.setOutput("file-a\nfile-b\n");

    const output = renderView(view);
    expect(output).toContain("file-a");
    expect(output).toContain("file-b");

    view.dispose();
  });

  it("does not append a trailing blank line in pretty-block pending mode", () => {
    const view = new BaseToolCallView(
      "call_pretty_pending",
      "shell_execute",
      markdownTheme,
      () => undefined
    );
    view.setFinalInput({ command: "ls" });
    view.setPrettyBlock("**Shell** `ls`", "", {
      isPending: true,
      useBackground: false,
    });

    const lines = view.render(80);
    expect(lines.length).toBeGreaterThan(0);
    const lastLine = lines.at(-1) ?? "";
    expect(lastLine.trim().length).toBeGreaterThan(0);

    view.dispose();
  });

  it("keeps one blank line between header and body in pretty-block non-pending mode", () => {
    const view = new BaseToolCallView(
      "call_pretty_full",
      "shell_execute",
      markdownTheme,
      () => undefined
    );
    view.setFinalInput({ command: "ls" });
    view.setOutput("a\nb");
    view.setPrettyBlock("**Shell** `ls`", "a\nb", { useBackground: false });

    const lines = view.render(80);
    const bodyFirstIdx = lines.findIndex((line) => line.includes("a"));
    expect(bodyFirstIdx).toBeGreaterThan(0);
    const lineBeforeBody = lines[bodyFirstIdx - 1] ?? "";
    expect(lineBeforeBody.trim().length).toBe(0);

    view.dispose();
  });

  it("sanitizes terminal controls at the default pretty-block boundary", () => {
    const view = new BaseToolCallView(
      "call_terminal_safety",
      "custom_tool",
      markdownTheme,
      () => undefined
    );
    view.setPrettyBlock("**custom**", "hello \u001b]52;c;cHduZWQ=\u0007", {
      useBackground: false,
    });

    const output = renderView(view);
    expect(output).toContain("^[]52;c;cHduZWQ=^G");
    expect(output).not.toContain("\u001b]");
    expect(output).not.toContain("\u0007");

    view.dispose();
  });

  it("batches a burst of large streaming input into one preview refresh", async () => {
    const requestRender = vi.fn();
    const view = new BaseToolCallView(
      "call_large_stream",
      "write_file",
      markdownTheme,
      requestRender
    );
    requestRender.mockClear();
    view.queueInputChunk('{"path":"large.ts","content":"');
    for (let index = 0; index < 2000; index += 1) {
      view.queueInputChunk(`line ${index}\\n`);
    }

    expect(requestRender).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();

    expect(requestRender).toHaveBeenCalledOnce();
    expect(renderView(view)).toContain("large.ts");
    expect(renderView(view)).toContain("1999");
    view.dispose();
  });

  it("flushes queued input before an immediate lease finish", () => {
    const transcript = new TranscriptOwner(() => 120);
    const lease = transcript.acquire(
      () =>
        new BaseToolCallView(
          "call_aborted_stream",
          "write_file",
          markdownTheme
        ),
      {
        dispose: (view) => view.dispose(),
        settle: (view) => view.settle(),
      }
    );
    lease.view.queueInputChunk(
      '{"path":"aborted.ts","content":"LATEST_PARTIAL_INPUT'
    );

    transcript.finish(lease);

    const output = transcript.render(120).join("\n");
    expect(output).toContain("aborted.ts");
    expect(output).toContain("LATEST_PARTIAL_INPUT");
  });
});

const collapseBlankLines = (lines: readonly string[]): string[] =>
  lines.map((line) => (line.trim().length === 0 ? "" : line.trimEnd()));

describe("BaseToolCallView render shape fixtures", () => {
  // Regression: pretty-block pending used to paint an internal "Executing..."
  // spinner into readBody, which competed with the foreground spinner.
  it("pretty-block pending mode renders only the header — no body, no trailing blank, no Executing", () => {
    const view = new BaseToolCallView(
      "call_px_pending",
      "shell_execute",
      markdownTheme,
      () => undefined
    );
    view.setFinalInput({ command: "ls" });
    view.setPrettyBlock("**Shell** `ls`", "", {
      isPending: true,
      useBackground: false,
    });

    const lines = collapseBlankLines(view.render(80));

    expect(lines).toMatchInlineSnapshot(`
      [
        " Shell ls",
      ]
    `);
    expect(lines.join("\n")).not.toContain("Executing");
  });

  // Regression: ensurePrettyBlockComponents used to keep a standalone Spacer(1)
  // between header and body, which emitted [""] even when the body was empty,
  // producing a ghost blank line above the foreground spinner.
  it("pretty-block non-pending mode renders [header, blank, body] — no trailing blank", () => {
    const view = new BaseToolCallView(
      "call_px_full",
      "shell_execute",
      markdownTheme,
      () => undefined
    );
    view.setFinalInput({ command: "ls" });
    view.setOutput("a\nb\nc");
    view.setPrettyBlock("**Shell** `ls`", "a\nb\nc", { useBackground: false });

    const lines = collapseBlankLines(view.render(80));

    expect(lines).toMatchInlineSnapshot(`
      [
        " Shell ls",
        "",
        " a",
        " b",
        " c",
      ]
    `);
  });

  // Regression: BaseToolCallView used to render an inline "Executing..." Text
  // child, which sat inside chatContainer far from the editor and clashed
  // with the idle placeholder's two blank lines.
  it("raw fallback path never emits 'Executing' — pending affordance lives in foreground spinner", () => {
    const view = new BaseToolCallView(
      "call_raw_pending",
      "shell_execute",
      markdownTheme,
      () => undefined
    );
    view.setFinalInput({ command: "ls -la" });

    const output = view.render(120).join("\n");
    expect(output).not.toContain("Executing");
    expect(output).not.toMatch(BRAILLE_SPINNER_GLYPHS);
  });

  // Regression: raw fallback used to carry a trailing blank line from
  // Markdown's `space` token, making the next container start with a gap.
  it("raw fallback path has no trailing blank line", () => {
    const view = new BaseToolCallView(
      "call_raw_noblank",
      "shell_execute",
      markdownTheme,
      () => undefined
    );
    view.setFinalInput({ command: "ls" });

    const lines = view.render(120);
    const lastLine = lines.at(-1) ?? "";
    expect(lastLine.trim().length).toBeGreaterThan(0);
  });

  // Regression: a freshly-created tool view used to render as zero lines
  // until a tool-input-delta arrived, causing the editor to briefly jump up
  // by the height the tool block eventually took. The pending indicator
  // reserves one visible line the moment the view mounts.
  it("renders a pending indicator before any input has arrived", () => {
    const view = new BaseToolCallView(
      "call_pending",
      "shell_execute",
      markdownTheme,
      () => undefined
    );

    const output = view.render(120).join("\n");
    expect(output).toMatch(BRAILLE_SPINNER_GLYPHS);
    expect(output).toContain("Preparing tool call");

    view.dispose();
  });

  it("replaces the pending indicator once real input arrives", () => {
    const view = new BaseToolCallView(
      "call_pending_replace",
      "shell_execute",
      markdownTheme,
      () => undefined
    );

    expect(view.render(120).join("\n")).toContain("Preparing tool call");

    view.setFinalInput({ command: "sleep 3" });

    const output = view.render(120).join("\n");
    expect(output).not.toContain("Preparing tool call");
    expect(output).not.toMatch(BRAILLE_SPINNER_GLYPHS);

    view.dispose();
  });
});

describe("progressive shared input ownership", () => {
  it.each([false, true])(
    "reveals generic input before execution (raw=%s)",
    async (raw) => {
      const view = new BaseToolCallView(
        "stream",
        "generic",
        markdownTheme,
        undefined,
        raw
      );
      await view.appendInputChunk('{"message":"EARLY');
      expect(view.render(120).join("\n")).toContain("EARLY");
      await view.appendInputChunk(' LATER"}');
      expect(view.render(120).join("\n")).toContain("LATER");
      view.dispose();
    }
  );

  it("owns streaming input even when a custom renderer claims an empty body", async () => {
    const view = new BaseToolCallView(
      "stream",
      "custom",
      markdownTheme,
      undefined,
      false,
      {
        custom: (target, _input, output) =>
          target.setPrettyBlock(
            "custom",
            typeof output === "string" ? output : ""
          ),
      }
    );
    await view.appendInputChunk('{"message":"EARLY');
    expect(view.render(120).join("\n")).toContain("EARLY");
    await view.appendInputChunk(' LATER"}');
    view.setFinalInput({ message: "EARLY LATER" });
    expect(view.render(120).join("\n")).toContain("LATER");
    view.setOutput("CUSTOM_RESULT");
    expect(view.render(120).join("\n")).toContain("CUSTOM_RESULT");
    expect(view.render(120).join("\n")).not.toContain("EARLY");
    view.dispose();
  });

  it("shows broken JSON safely instead of silently dropping input", async () => {
    const view = new BaseToolCallView("stream", "generic", markdownTheme);
    await view.appendInputChunk("broken EARLY \u001b]52;c;payload\u0007");
    const text = view.render(120).join("\n");
    expect(text).toContain("EARLY");
    expect(text).not.toContain("\u001b]");
    expect(text).not.toContain("\u0007");
    view.dispose();
  });
});

describe("characterization: shared terminal states", () => {
  it("raw mode bypasses custom renderers and preserves input and result", async () => {
    const renderer = vi.fn();
    const view = new BaseToolCallView(
      "raw",
      "custom",
      markdownTheme,
      undefined,
      true,
      { custom: renderer }
    );
    await view.appendInputChunk('{"content":"RAW_EARLY\\nRAW_LATER"}');
    expect(view.render(120).join("\n")).toContain("RAW_EARLY\\nRAW_LATER");
    view.setFinalInput({ content: "RAW_EARLY\nRAW_LATER" });
    view.setOutput("RAW_RESULT");
    expect(view.render(120).join("\n")).toContain("RAW_RESULT");
    expect(renderer).not.toHaveBeenCalled();
    view.dispose();
  });

  it("denied output does not render a success result", () => {
    const view = new BaseToolCallView("denied", "generic", markdownTheme);
    view.setFinalInput({ path: "x" });
    view.setOutputDenied("DENIED_SENTINEL");
    expect(view.render(120).join("\n")).toContain("DENIED_SENTINEL");
    view.dispose();
  });

  it("dispose stops pending animation without inventing an output on abort", () => {
    vi.useFakeTimers();
    const requestRender = vi.fn();
    const view = new BaseToolCallView(
      "abort",
      "generic",
      markdownTheme,
      requestRender
    );
    const before = requestRender.mock.calls.length;
    vi.advanceTimersByTime(80);
    expect(requestRender.mock.calls.length).toBeGreaterThan(before);
    view.dispose();
    const stopped = requestRender.mock.calls.length;
    vi.advanceTimersByTime(160);
    expect(requestRender).toHaveBeenCalledTimes(stopped);
    expect(view.render(120).join("\n")).not.toContain("Output");
    vi.useRealTimers();
  });
});
