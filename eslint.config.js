import eslint from "@eslint/js"
import importSortPlugin from "eslint-plugin-simple-import-sort"
import tseslint from "typescript-eslint"

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    plugins: {
      "simple-import-sort": importSortPlugin,
    },
    rules: {
      "comma-dangle": ["error", "always-multiline"],
      "indent": ["error", 2],
      "no-inline-comments": "error",
      "no-trailing-spaces": "error",
      "quotes": ["error", "double", { "avoidEscape": true }],
      "semi": ["error", "never"],
      "simple-import-sort/exports": "error",
      "simple-import-sort/imports": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
        },
      ],
    },
  },
  {
    ignores: ["dist/**", "coverage/**", "api-docs/**", "node_modules/**", "scripts/**"],
  },
)
