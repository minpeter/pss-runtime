import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

const githubExpression = (name) => `\${{ ${name} }}`;
const CHECKOUT_ACTION =
  "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1";
const PNPM_ACTION =
  "pnpm/action-setup@73e46992e05b19abd31f2f3c20e0e7370d762115";
const NODE_ACTION =
  "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce";
const UPLOAD_ACTION =
  "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9";
const SANDBOX_ACTION = "./.github/actions/ci-sandbox-prerequisite";
const CANONICAL_STEPS_SHA256 = {
  artifacts: "e75de249f84bf75ddf639da8a3e884731dc86e8fb901e280f36c70963f33076f",
  validation:
    "3da2a920b23b3287f3072ee4b9dff396f90d98dd269bfa07af499664f703e614",
};
const CALLED_JOB_IDS = ["validation", "artifacts"];
const CALLED_JOB_KEYS = new Set([
  "continue-on-error",
  "name",
  "runs-on",
  "steps",
  "strategy",
  "timeout-minutes",
]);
const WORKFLOW_PERMISSIONS = { contents: "read" };
const JOB_NAMES = {
  artifacts: "Coverage, build, and release validation (node 24)",
  validation: `Validate (node ${githubExpression("matrix.node")})`,
};

const NODE_24_STEPS = new Set([
  "Audit dependencies",
  "Check workspace version drift",
  "Check unused files and exports (Knip)",
  "Check duplicate code (jscpd)",
  "Check core package coverage",
  "Check extension package coverage",
  "Check Worker coverage",
  "Check bundle size budget",
  "Produce test-timing report",
]);
const CALLED_ACTION_STEPS = [
  { name: "Checkout", uses: CHECKOUT_ACTION, with: { "fetch-depth": 0 } },
  { name: "Setup pnpm", uses: PNPM_ACTION },
  { name: "Install sandbox prerequisite", uses: SANDBOX_ACTION },
  {
    name: "Setup Node.js",
    uses: NODE_ACTION,
    with: { "node-version": githubExpression("matrix.node"), cache: "pnpm" },
  },
  {
    name: "Setup Node.js",
    uses: NODE_ACTION,
    with: { "node-version": "24", cache: "pnpm" },
  },
  {
    name: "Upload test-timing report",
    uses: UPLOAD_ACTION,
    if: githubExpression("always()"),
    with: {
      name: "test-timing",
      path: "report/test-timing.json",
      "retention-days": 7,
    },
  },
];

function policyStep(step) {
  if (step?.["continue-on-error"] !== false) {
    return step;
  }
  const { "continue-on-error": _ignored, ...rest } = step;
  return rest;
}

function canonicalValue(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalValue);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalValue(value[key])])
    );
  }
  return value;
}

function stepsDigest(steps) {
  return createHash("sha256")
    .update(JSON.stringify(canonicalValue(steps.map(policyStep))))
    .digest("hex");
}

function hasAllowedCondition(step, jobId) {
  return (
    step?.if === undefined ||
    (jobId === "validation" &&
      NODE_24_STEPS.has(step?.name) &&
      step.if === "matrix.node == '24'") ||
    (step?.name === "Upload test-timing report" &&
      step.if === githubExpression("always()"))
  );
}

function actionProblems(step, jobId, workflowPath) {
  if (
    step?.uses === undefined ||
    CALLED_ACTION_STEPS.some((expected) =>
      isDeepStrictEqual(policyStep(step), expected)
    )
  ) {
    return [];
  }
  return [
    `${workflowPath} runner job "${jobId}" uses an unapproved action or action semantics`,
  ];
}

function calledJobShapeProblems(jobId, job, workflowPath) {
  const unknownKeys = Object.keys(job ?? {}).filter(
    (key) => !CALLED_JOB_KEYS.has(key)
  );
  const problems = [];
  if (unknownKeys.length > 0) {
    problems.push(
      `${workflowPath} runner job "${jobId}" has unapproved fields: ${unknownKeys.join(", ")}`
    );
  }
  if (job?.["runs-on"] !== "ubuntu-24.04") {
    problems.push(
      `${workflowPath} runner job "${jobId}" must run on ubuntu-24.04`
    );
  }
  if (job?.name !== JOB_NAMES[jobId]) {
    problems.push(
      `${workflowPath} runner job "${jobId}" must use the canonical name`
    );
  }
  return problems;
}

function calledJobProblems(jobId, job, workflowPath) {
  const problems = calledJobShapeProblems(jobId, job, workflowPath);
  const steps = job?.steps ?? [];
  if (stepsDigest(steps) !== CANONICAL_STEPS_SHA256[jobId]) {
    problems.push(
      `${workflowPath} runner job "${jobId}" must use the exact canonical validation steps`
    );
  }
  if (job?.defaults !== undefined) {
    problems.push(
      `${workflowPath} runner job "${jobId}" must not define execution defaults`
    );
  }
  if (job?.env !== undefined) {
    problems.push(
      `${workflowPath} runner job "${jobId}" must not define inherited environment`
    );
  }
  const expectedStrategy =
    jobId === "validation"
      ? { "fail-fast": false, matrix: { node: ["24", "26"] } }
      : undefined;
  if (!isDeepStrictEqual(job?.strategy, expectedStrategy)) {
    problems.push(
      `${workflowPath} runner job "${jobId}" must use the exact validation matrix`
    );
  }
  const checkouts = steps.filter((step) => step?.uses === CHECKOUT_ACTION);
  if (
    checkouts.length !== 1 ||
    !isDeepStrictEqual(policyStep(checkouts[0]), CALLED_ACTION_STEPS[0])
  ) {
    problems.push(
      `${workflowPath} runner job "${jobId}" must use exactly one canonical same-SHA checkout`
    );
  }
  if (job?.["timeout-minutes"] !== 45) {
    problems.push(
      `${workflowPath} runner job "${jobId}" must use timeout-minutes: 45`
    );
  }
  if (![undefined, false].includes(job?.["continue-on-error"])) {
    problems.push(`${workflowPath} runner job "${jobId}" must fail closed`);
  }
  if (job?.if !== undefined) {
    problems.push(
      `${workflowPath} runner job "${jobId}" must not have a skip condition`
    );
  }
  for (const step of steps) {
    if (!hasAllowedCondition(step, jobId)) {
      problems.push(
        `${workflowPath} runner job "${jobId}" step "${step?.name ?? "?"}" has an unapproved condition`
      );
    }
    problems.push(...actionProblems(step, jobId, workflowPath));
    if (![undefined, false].includes(step?.["continue-on-error"])) {
      problems.push(
        `${workflowPath} runner job "${jobId}" step "${step?.name ?? "?"}" must fail closed`
      );
    }
  }
  return problems;
}

export function calledWorkflowProblems(doc, workflowPath) {
  const problems = [];
  if (doc?.name !== "CI") {
    problems.push(`${workflowPath} must retain the canonical CI workflow name`);
  }
  if (!isDeepStrictEqual(doc?.permissions, WORKFLOW_PERMISSIONS)) {
    problems.push(`${workflowPath} must use exact read-only permissions`);
  }
  if (doc?.defaults !== undefined) {
    problems.push(`${workflowPath} must not define execution defaults`);
  }
  if (doc?.env !== undefined) {
    problems.push(`${workflowPath} must not define inherited environment`);
  }
  const jobIds = Object.keys(doc?.jobs ?? {});
  if (!isDeepStrictEqual(jobIds, CALLED_JOB_IDS)) {
    problems.push(
      `${workflowPath} must contain exactly the canonical jobs: ${CALLED_JOB_IDS.join(", ")}`
    );
  }
  problems.push(
    ...Object.entries(doc?.jobs ?? {}).flatMap(([jobId, job]) =>
      calledJobProblems(jobId, job, workflowPath)
    )
  );
  return problems;
}
