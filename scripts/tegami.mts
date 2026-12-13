import { tegami } from "tegami";
import { runCli } from "tegami/cli";
import { github } from "tegami/plugins/github";

// Built-in extensions publish on their own so `pss extension install/update`
// can deliver them between coding-agent releases; the coding-agent bundle
// still inlines them as the default fallback.
const builtinExtensions = new Set([
  "@minpeter/pss-extension-latex",
  "@minpeter/pss-extension-mermaid",
  "@minpeter/pss-extension-web",
]);

const MAX_PR_DEFAULT_CHANGELOG_CHARS = 35_000;
const MAX_PR_BODY_CHARS = 58_000;
const MAX_RELEASE_DEFAULT_CHANGELOG_CHARS = 35_000;
const MAX_RELEASE_BODY_CHARS = 110_000;

interface ChangelogSummaryEntry {
  filename: string;
  id: string;
  sections: { content: string; title: string }[];
}

function addUniqueEntries(
  seen: Set<string>,
  target: ChangelogSummaryEntry[],
  entries: ChangelogSummaryEntry[] | undefined
): void {
  for (const entry of entries ?? []) {
    if (!seen.has(entry.id)) {
      seen.add(entry.id);
      target.push(entry);
    }
  }
}

function changelogChars(entries: Iterable<ChangelogSummaryEntry>): number {
  let total = 0;
  for (const entry of entries) {
    for (const section of entry.sections) {
      total += section.title.length + section.content.length + 16;
    }
  }
  return total;
}

function formatBoundedReleaseNotes(entries: ChangelogSummaryEntry[]): string {
  const blocks: string[] = [];
  let total = 0;
  for (const entry of entries) {
    for (const section of entry.sections) {
      const block = section.content
        ? `### ${section.title}\n\n${section.content}`
        : `### ${section.title}`;
      if (total + block.length + 2 > MAX_RELEASE_BODY_CHARS) {
        blocks.push(
          "_Release notes truncated to fit GitHub's limit. See `CHANGELOG.md` in the package for the full history._"
        );
        return blocks.join("\n\n");
      }
      blocks.push(block);
      total += block.length + 2;
    }
  }
  return blocks.join("\n\n");
}

function formatCompactPrBody(
  packageLines: string[],
  publishLines: string[],
  entries: ChangelogSummaryEntry[]
): string {
  const lines = [
    "## Summary",
    "",
    "All bumped packages.",
    "",
    "| Package | From | To |",
    "| --- | --- | --- |",
    ...packageLines,
    "",
    "## Publish",
    "",
    "The following packages will be published if merged:",
    "",
    "| Package | Version | Registry |",
    "| --- | --- | --- |",
    ...publishLines,
    "",
    `## Changelogs (${entries.length} entries)`,
    "",
    "Full release notes are written to each package's `CHANGELOG.md` in this PR.",
    "",
  ];
  let body = lines.join("\n");
  for (const entry of entries) {
    const titles = entry.sections.map((section) => section.title).join("; ");
    const bullet = `- \`${entry.filename}\`: ${titles}\n`;
    if (body.length + bullet.length + 120 > MAX_PR_BODY_CHARS) {
      body +=
        "\n_Remaining entries omitted to stay within GitHub's PR body limit._\n";
      break;
    }
    body += bullet;
  }
  return body;
}

// Tegami propagates dependency bumps through private packages unless they are
// removed from its graph. Keep every non-release workspace explicit here; the
// config test derives the expected list from package manifests and fails when a
// new private or experimental workspace is not added.
const releaseIgnore = [
  "pss-next",
  "@minpeter/pss-worker-agent",
  "@minpeter/pss-kernel",
  "@minpeter/pss-bench-shared",
  "@minpeter/pss-benchmark-compaction-score",
  "@minpeter/pss-benchmark-nextjs",
  "@minpeter/pss-edit-format-bench",
  "@minpeter/pss-runtime-edge-image-qa",
  "@minpeter/pss-celld-qa",
  "@minpeter/pss-example-background-subagent",
  "@minpeter/pss-example-basic",
  "@minpeter/pss-example-evals",
  "@minpeter/pss-example-hooks",
  "@minpeter/pss-example-local-file-agent",
  "@minpeter/pss-example-sync-subagent",
];

const paper = tegami({
  ignore: releaseIgnore,
  npm: {
    client: "pnpm",
    bumpDep: ({ dependent, kind }) => {
      if (releaseIgnore.includes(dependent.name)) {
        return false;
      }
      // Built-in extensions peer-depend on the coding agent; a coding-agent
      // release must refresh their peer range with a patch, never a major.
      if (
        kind === "peerDependencies" &&
        builtinExtensions.has(dependent.name)
      ) {
        return "patch";
      }
      switch (kind) {
        case "dependencies":
        case "optionalDependencies":
          return "patch";
        case "devDependencies":
          return false;
        case "peerDependencies":
          return "major";
        default:
          return false;
      }
    },
    trustedPublish: {
      provider: "github",
      workflow: "release.yml",
    },
  },
  packages: {
    "@minpeter/pss-runtime": {
      npm: {
        distTag: "latest",
      },
    },
    "@minpeter/pss-coding-agent": {
      npm: {
        distTag: "latest",
      },
    },
    "@minpeter/pss-extension-latex": {
      npm: {
        distTag: "latest",
      },
    },
    "@minpeter/pss-extension-mermaid": {
      npm: {
        distTag: "latest",
      },
    },
    "@minpeter/pss-extension-web": {
      npm: {
        distTag: "latest",
      },
    },
  },
  plugins: [
    github({
      repo: "minpeter/pss-runtime",
      release: {
        create({ pkg, plan }) {
          const entries = plan.packages.get(pkg.id)?.changelogs ?? [];
          if (changelogChars(entries) <= MAX_RELEASE_DEFAULT_CHANGELOG_CHARS) {
            return {};
          }
          return { notes: formatBoundedReleaseNotes(entries) };
        },
      },
      versionPr: {
        base: "main",
        create({ draft, plan, getPreviousVersion }) {
          const seen = new Set<string>();
          const entries: ChangelogSummaryEntry[] = [];
          const packageLines: string[] = [];
          for (const [id, packageDraft] of draft.getPackageDrafts()) {
            const pkg = this.graph.get(id);
            if (!pkg) {
              continue;
            }
            addUniqueEntries(seen, entries, packageDraft.changelogs);
            const from = getPreviousVersion(id);
            if (from && pkg.version && from !== pkg.version) {
              packageLines.push(
                `| \`${pkg.name}\` | \`${from}\` | \`${pkg.version}\` |`
              );
            }
          }
          if (changelogChars(entries) <= MAX_PR_DEFAULT_CHANGELOG_CHARS) {
            return {};
          }
          const publishLines: string[] = [];
          for (const [id, { preflight, npm }] of plan?.packages ?? []) {
            const pkg = preflight?.shouldPublish ? this.graph.get(id) : null;
            if (!pkg) {
              continue;
            }
            const distTag = npm?.distTag ? ` (dist-tag: ${npm.distTag})` : "";
            publishLines.push(
              `| \`${pkg.name}\` | \`${pkg.version}\`${distTag} | \`${pkg.manager}\` |`
            );
          }
          return {
            body: formatCompactPrBody(packageLines, publishLines, entries),
          };
        },
      },
    }),
  ],
});

await runCli(paper);
