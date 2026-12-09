import { bindings, defineConfig, exports } from "cf/config";

export default defineConfig({
  worker: {
    name: "pss-kernel",
    compatibilityDate: "2026-09-07",
    entrypoint: "src/index.ts",
    env: {
      KERNELS: bindings.durableObject({
        worker: "pss-kernel",
        exportName: "Kernel",
      }),
    },
    exports: {
      Kernel: exports.durableObject({
        storage: "sqlite",
      }),
    },
  },
});
