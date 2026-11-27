import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // The platform (own package, own lint) lives in platform/.
    "platform/**",
    // CSS tokens are intentional hex values. Do not lint.
    "app/globals.css",
    // ESLint config contains hex in rule message examples. Do not lint.
    "eslint.config.mjs",
  ]),
  {
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "Literal[value=/^#[0-9a-fA-F]{3,8}$/]",
          message:
            "No hardcoded hex. Use a CSS token (e.g. var(--ink)) or a class defined in globals.css.",
        },
        {
          selector: "Literal[value=/\\[#[0-9a-fA-F]{3,8}\\]/]",
          message:
            "No arbitrary hex in a Tailwind class (e.g. bg-[#0e0e10]). Use a token-backed class instead.",
        },
      ],
    },
  },
]);

export default eslintConfig;
