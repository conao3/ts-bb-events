import { defineConfig, type ViteUserConfig } from "vite-plus"

export default defineConfig({
  fmt: {
    semi: false,
    singleQuote: false,
    trailingComma: "all",
    sortPackageJson: false,
  },
  lint: {
    categories: { correctness: "error", suspicious: "warn" },
    ignorePatterns: ["node_modules", "dist", ".direnv"],
    options: { typeAware: true, typeCheck: true },
  },
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["test/msw.setup.ts"],
  },
  pack: {
    entry: { cli: "src/cli.ts" },
    platform: "node",
    target: "node26",
    format: "esm",
    dts: false,
    deps: { alwaysBundle: [/.*/] },
    outExtensions: () => ({ js: ".mjs" }),
    outputOptions: { codeSplitting: false },
  },
  run: {
    tasks: {
      check: { command: "vp check && vp test", cache: { untrackedEnv: ["TSRS_BINARY"] } },
    },
  },
} satisfies ViteUserConfig)
