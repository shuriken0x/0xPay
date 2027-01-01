import eslint from "@eslint/js"
import nextPlugin from "@next/eslint-plugin-next"
import query from "@tanstack/eslint-plugin-query"
import prettier from "eslint-config-prettier"
import drizzle from "eslint-plugin-drizzle"
import jsxA11y from "eslint-plugin-jsx-a11y"
import perfectionist from "eslint-plugin-perfectionist"
import react from "eslint-plugin-react"
import reactHooks from "eslint-plugin-react-hooks"
import { defineConfig, globalIgnores } from "eslint/config"
import globals from "globals"
import tseslint from "typescript-eslint"

const webFiles = ["apps/web/**/*.{ts,tsx}", "libs/client/**/*.{ts,tsx}"]
const backendFiles = ["apps/api/**/*.ts", "libs/mq/**/*.ts", "libs/chains/**/*.ts"]

const rawSafeAreaPattern = "safe-area-inset|--tg-(content-)?safe-area|--safe-|--content-safe-"
const rawSafeAreaMessage = "Use `--edge-top` and `--edge-bottom` instead of raw safe-area values."

const mqSendWithoutDb =
  'CallExpression[callee.property.name="transaction"] CallExpression:matches([callee.object.name=/^(mq|boss)$/], [callee.object.property.name=/^(mq|boss)$/])[callee.property.name=/^(send|insert)/]:not(:has(Property[key.name="db"] > CallExpression[callee.name="fromDrizzle"]))'

const outerDbInTransaction =
  'CallExpression[callee.property.name="transaction"] > :function :matches(MemberExpression[object.name="db"], MemberExpression[object.property.name="db"])'

export default defineConfig([
  globalIgnores([
    "**/node_modules/**",
    "**/dist/**",
    "**/.next/**",
    "**/.next-dev/**",
    "**/coverage/**",
    "**/standalone/**",
    "**/.turbo/**",
    "**/out/**",
    "**/.artifacts/**",
    "**/.playwright-mcp/**",
    "**/playwright-report/**",
    "**/test-results/**",
    "**/.deploy/**",
    "docs/**",
  ]),
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{js,mjs,cjs}"],
    languageOptions: {
      globals: globals.node,
    },
  },
  {
    // Every TypeScript file. `any` is allowed on purpose, so the type-aware `no-unsafe-*` presets stay off.
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      globals: globals.node,
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      // A switch ends with `default: throw new NeverError(value)`. The compiler checks the union, this rule checks the default exists.
      "default-case": ["warn", { commentPattern: "^no default$" }],
      "default-case-last": "error",
    },
  },
  {
    files: webFiles,
    plugins: {
      "@next/next": nextPlugin,
      "jsx-a11y": jsxA11y,
      react,
      "react-hooks": reactHooks,
    },
    settings: {
      react: { version: "detect" },
    },
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
    rules: {
      ...react.configs.recommended.rules,
      // Keep the hook ordering and dependency checks enabled. Compiler diagnostics are opt-in for this repository.
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      ...nextPlugin.configs.recommended.rules,
      ...jsxA11y.configs.recommended.rules,
      "react/react-in-jsx-scope": "off",
      "react/prop-types": "off",
      "@next/next/no-html-link-for-pages": "off",
      // These client-side auth flows intentionally perform a full navigation after token/session changes.
      "@next/next/no-location-assign-relative-destination": "off",
      // Components use only `--edge-*`. The raw safe-area variables live in global.css.
      "no-restricted-syntax": [
        "error",
        { selector: `Literal[value=/${rawSafeAreaPattern}/]`, message: rawSafeAreaMessage },
        { selector: `TemplateElement[value.raw=/${rawSafeAreaPattern}/]`, message: rawSafeAreaMessage },
      ],
    },
  },
  {
    files: backendFiles,
    ignores: ["apps/api/drizzle.config.ts", "apps/api/scripts/**", "**/vitest.config.ts"],
    plugins: { drizzle, perfectionist },
    languageOptions: {
      globals: globals.node,
      // Type-aware rules run only on the backend. A file that is in no tsconfig (specs, e2e) needs `allowDefaultProject`.
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // An unhandled rejection crashes the process, so every promise is awaited, returned, or marked with `void`.
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        { allowDefaultCaseForExhaustiveSwitch: true, considerDefaultExhaustiveForUnions: false },
      ],
      // Every constructor parameter property declares `protected` or `private`, never an implicit public.
      "@typescript-eslint/explicit-member-accessibility": [
        "warn",
        { accessibility: "off", overrides: { parameterProperties: "explicit" } },
      ],
      "no-console": "warn",
      "drizzle/enforce-delete-with-where": ["error", { drizzleObjectName: ["db", "tx"] }],
      "drizzle/enforce-update-with-where": ["error", { drizzleObjectName: ["db", "tx"] }],
      // Rule options are not merged between blocks: add new selectors to this array instead of opening another block.
      "no-restricted-syntax": [
        "error",
        {
          selector: mqSendWithoutDb,
          message: "Pass `db: fromDrizzle(tx, sql)` when sending a pg-boss job inside a Drizzle transaction.",
        },
        { selector: outerDbInTransaction, message: "Use `tx` inside a transaction." },
        {
          // The language is shared by the whole process
          selector: 'CallExpression[callee.property.name="changeLanguage"]',
          message: "Use `i18n.getFixedT(locale)` on the server.",
        },
      ],
      "perfectionist/sort-classes": [
        "error",
        {
          type: "unsorted",
          groups: [
            "property",
            "constructor",
            ["method", "get-method", "set-method", "function-property"],
            "lifecycle-hook",
            "static-method",
            "static-factory",
          ],
          customGroups: [
            {
              groupName: "lifecycle-hook",
              selector: "method",
              elementNamePattern:
                "^(onModuleInit|onApplicationBootstrap|onModuleDestroy|beforeApplicationShutdown|onApplicationShutdown)$",
            },
            {
              groupName: "static-factory",
              selector: "method",
              modifiers: ["static"],
              elementNamePattern: "^(initialize|forRoot|forRootAsync|forFeature)$",
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      "libs/share/**/*.ts",
      "tools/devops/**/*.ts",
      "libs/client/**/*.{ts,tsx}",
      "apps/e2e/**/*.ts",
      "apps/web/**/*.{ts,tsx}",
    ],
    ignores: ["**/vitest.config.ts", "**/vitest.setup.ts"],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/switch-exhaustiveness-check": [
        "error",
        { allowDefaultCaseForExhaustiveSwitch: true, considerDefaultExhaustiveForUnions: false },
      ],
    },
  },
  {
    files: ["libs/client/src/ui/**/*.{ts,tsx}"],
    rules: {
      // These are reusable headless primitives. Their empty slots and delegated interactions are intentional.
      "jsx-a11y/click-events-have-key-events": "off",
      "jsx-a11y/heading-has-content": "off",
      "jsx-a11y/label-has-associated-control": "off",
      "jsx-a11y/no-autofocus": "off",
      "jsx-a11y/no-noninteractive-element-interactions": "off",
    },
  },
  {
    // Amounts go through the configured `Numeric` clone, so only its module imports decimal.js.
    // Rule options are not merged between blocks: add new restricted imports here.
    files: ["**/*.{ts,tsx,js,mjs,cjs}"],
    ignores: ["libs/share/**/numeric{.ts,/index.ts}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "decimal.js", message: "Import `Numeric` from `@share/numeric` instead." },
            {
              name: "@nestjs/common",
              importNames: ["forwardRef"],
              message: "Extract the shared logic into a third provider instead of using forwardRef.",
            },
          ],
          patterns: [{ group: ["decimal.js/*"], message: "Import `Numeric` from `@share/numeric` instead." }],
        },
      ],
    },
  },
  {
    // Ban @Optional() and forwardRef() in apps/api. Rule options are not merged between blocks.
    files: ["apps/api/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "decimal.js", message: "Import `Numeric` from `@share/numeric` instead." },
            {
              name: "@nestjs/common",
              importNames: ["forwardRef", "Optional"],
              message:
                "Do not use forwardRef (extract shared logic into a third provider) or @Optional() in apps/api (inject required dependencies and pass mocks in tests).",
            },
          ],
          patterns: [{ group: ["decimal.js/*"], message: "Import `Numeric` from `@share/numeric` instead." }],
        },
      ],
    },
  },
  {
    // The web may import only types from server code. Must stay after the base `no-restricted-imports` block.
    files: webFiles,
    rules: {
      "no-restricted-imports": "off", // the base rule cannot tell type imports apart
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "decimal.js", message: "Import `Numeric` from `@share/numeric` instead." },
            { name: "drizzle-orm", allowTypeImports: true, message: "The web may only import types from drizzle-orm." },
          ],
          patterns: [
            { group: ["decimal.js/*"], message: "Import `Numeric` from `@share/numeric` instead." },
            {
              group: ["drizzle-orm/*"],
              allowTypeImports: true,
              message: "The web may only import types from drizzle-orm.",
            },
            {
              group: ["@share/db", "@share/db/*"],
              allowTypeImports: true,
              message: "Database code is server-only. Use `import type`.",
            },
          ],
        },
      ],
    },
  },
  ...query.configs["flat/recommended"].map((config) => ({ ...config, files: webFiles })),
  prettier,
])
