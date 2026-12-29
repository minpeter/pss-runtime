import {
  type DefaultTextStyle,
  Markdown,
  type MarkdownTheme,
  Text,
} from "@earendil-works/pi-tui";
import { renderBoundedText } from "./bounded-text";
import {
  type ColdContent,
  type ColdTheme,
  captureStyle,
  preservePresentation,
} from "./cold-content";

/** Host-owned views retain source explicitly; no reads of pi-tui private state. */
export class SnapshotText extends Text {
  #source: string;
  readonly #paddingX: number;
  readonly #paddingY: number;
  #background: ((text: string) => string) | undefined;

  constructor(
    text = "",
    paddingX = 1,
    paddingY = 1,
    background?: (text: string) => string
  ) {
    super(text, paddingX, paddingY, background);
    this.#source = text;
    this.#paddingX = paddingX;
    this.#paddingY = paddingY;
    this.#background = background;
  }
  override setText(text: string): void {
    this.#source = text;
    super.setText(text);
  }
  override setCustomBgFn(background?: (text: string) => string): void {
    this.#background = background;
    super.setCustomBgFn(background);
  }
  override render(width: number): string[] {
    return width <= 3
      ? renderBoundedText(
          this.#source,
          { width, paddingX: this.#paddingX, paddingY: this.#paddingY },
          this.#background
        )
      : [...super.render(width)];
  }
  captureCold(width: number): ColdContent {
    return preservePresentation(
      {
        kind: "text",
        text: this.#source,
        paddingX: this.#paddingX,
        paddingY: this.#paddingY,
        background: this.#background && captureStyle(this.#background),
      },
      this.render(width),
      width
    );
  }
}

export class SnapshotMarkdown extends Markdown {
  #source: string;
  readonly #paddingX: number;
  readonly #paddingY: number;
  readonly #theme: MarkdownTheme;
  readonly #style: DefaultTextStyle | undefined;

  constructor(
    text: string,
    paddingX: number,
    paddingY: number,
    theme: MarkdownTheme,
    style?: DefaultTextStyle
  ) {
    super(text, paddingX, paddingY, theme, style);
    this.#source = text;
    this.#paddingX = paddingX;
    this.#paddingY = paddingY;
    this.#theme = theme;
    this.#style = style;
  }
  override setText(text: string): void {
    this.#source = text;
    super.setText(text);
  }
  captureCold(width: number): ColdContent {
    const {
      highlightCode,
      codeBlockIndent,
      resolveLink,
      showLinkUrls,
      ...styles
    } = this.#theme;
    const highlighted: Record<string, readonly string[]> = {};
    const resolvedLinks: Record<string, string | null> = {};
    let rows: readonly string[];
    if (highlightCode || resolveLink) {
      // Capture callback results once synchronously while HOT. COLD only looks up copied data.
      const capturingTheme: MarkdownTheme = {
        ...this.#theme,
        ...(highlightCode
          ? {
              highlightCode: (code: string, language?: string) => {
                const lines = highlightCode(code, language);
                highlighted[JSON.stringify([code, language])] = [...lines];
                return lines;
              },
            }
          : {}),
        ...(resolveLink
          ? {
              resolveLink: (href: string) => {
                const resolved = resolveLink(href);
                resolvedLinks[href] = resolved ?? null;
                return resolved;
              },
            }
          : {}),
      };
      rows = new Markdown(
        this.#source,
        this.#paddingX,
        this.#paddingY,
        capturingTheme,
        this.#style
      ).render(width);
    } else {
      rows = super.render(width);
    }
    const theme = {
      ...Object.fromEntries(
        Object.entries(styles).map(([key, value]) => [key, captureStyle(value)])
      ),
      ...(codeBlockIndent === undefined ? {} : { codeBlockIndent }),
      ...(showLinkUrls === undefined ? {} : { showLinkUrls }),
      ...(highlightCode ? { highlighted } : {}),
      ...(resolveLink ? { resolvedLinks } : {}),
    } as ColdTheme;
    const { color, bgColor, ...flags } = this.#style ?? {};
    return preservePresentation(
      {
        kind: "markdown",
        text: this.#source,
        paddingX: this.#paddingX,
        paddingY: this.#paddingY,
        theme,
        defaultStyle: this.#style && {
          ...flags,
          color: color && captureStyle(color),
          bgColor: bgColor && captureStyle(bgColor),
        },
      },
      rows,
      width
    );
  }
}
