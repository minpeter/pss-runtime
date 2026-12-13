## @minpeter/pss-extension-mermaid@0.0.1

### Update pi-tui to 1.x and AI SDK dependencies

Update `@earendil-works/pi-tui` to `^1.4.0` and adapt `@minpeter/pss-coding-agent`, `@minpeter/pss-extension-latex`, and `@minpeter/pss-extension-mermaid` to the 1.x TUI API. Bump `ai` to `7.1.1` and refresh `@ai-sdk/*` provider packages across `@minpeter/pss-runtime`, `@minpeter/pss-coding-agent`, and `@minpeter/pss-extension-web`.

### Add Mermaid ASCII diagram renderer with composable assistant renderers

Compose fallback assistant renderers into an ordered chain, and render mermaid fences as CJK-safe Unicode box art below their preserved source via the new mermaid extension.

### Declare the coding agent dependency in extensions

Add @minpeter/pss-coding-agent as a dev dependency of the LaTeX, Mermaid, and web extensions so Turborepo 2.10.8 boundaries accepts the /extension imports.

### Publish built-in extensions to the latest dist-tag

The extension manager resolves tagless installs through `latest`, so the built-in extensions now publish there instead of `next`; this release also moves `latest` off the stale pre-#335 builds.

### Update the pi-tui renderer dependency

Bump @earendil-works/pi-tui from 0.82.1 to 0.83.0 in the coding agent and the LaTeX and Mermaid extensions.

### Publish built-in extensions as installable packages

First publish of the three built-in extensions with their publishable manifests (no private flag, concrete peer ranges), enabling `pss extension install`/`update` to deliver them between coding-agent releases.

### Harden extension packages

Ship explicit license, public-access, and provenance metadata, validate packed ESM types, and enforce package-specific test coverage floors.

## @minpeter/pss-extension-mermaid@0.0.1-next.4

### Harden extension packages

Ship explicit license, public-access, and provenance metadata, validate packed ESM types, and enforce package-specific test coverage floors.

## @minpeter/pss-extension-mermaid@0.0.1-next.3

### Publish built-in extensions to the latest dist-tag

The extension manager resolves tagless installs through `latest`, so the built-in extensions now publish there instead of `next`; this release also moves `latest` off the stale pre-#335 builds.

## @minpeter/pss-extension-mermaid@0.0.1-next.2 (next)

### Publish built-in extensions as installable packages

First publish of the three built-in extensions with their publishable manifests (no private flag, concrete peer ranges), enabling `pss extension install`/`update` to deliver them between coding-agent releases.

## @minpeter/pss-extension-mermaid@0.0.1-next.1 (next)

### Declare the coding agent dependency in extensions

Add @minpeter/pss-coding-agent as a dev dependency of the LaTeX, Mermaid, and web extensions so Turborepo 2.10.8 boundaries accepts the /extension imports.

### Update the pi-tui renderer dependency

Bump @earendil-works/pi-tui from 0.82.1 to 0.83.0 in the coding agent and the LaTeX and Mermaid extensions.
