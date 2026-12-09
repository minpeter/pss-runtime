import { bindings, defineConfig, exports } from "cf/config";

export default defineConfig((ctx) => {
  const isDev = ctx.mode === "dev";
  const workerName = isDev ? "pss-worker-agent-dev" : "pss-worker-agent";
  const environment = isDev ? "development" : "production";
  const ingressDryRun = isDev
    ? process.env.TELEGRAM_INGRESS_DRY_RUN
    : undefined;

  return {
    worker: {
      name: workerName,
      compatibilityDate: "2026-06-08",
      compatibilityFlags: ["nodejs_compat"],
      entrypoint: "src/index.ts",
      observability: {
        logs: {
          enabled: true,
          invocationLogs: true,
        },
        traces: {
          enabled: true,
        },
      },
      env: {
        ENVIRONMENT: bindings.text(environment),
        ...(ingressDryRun
          ? {
              TELEGRAM_INGRESS_DRY_RUN: bindings.text(ingressDryRun),
            }
          : {}),
        AGENT_DO: bindings.durableObject({
          worker: workerName,
          exportName: "AgentDurableObject",
        }),
        CF_VERSION_METADATA: bindings.versionMetadata(),
      },
      exports: {
        AgentDurableObject: exports.durableObject({
          storage: "sqlite",
        }),
      },
    },
  };
});
