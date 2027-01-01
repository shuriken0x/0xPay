# Shared package

What the shared package holds and how api and web use it. Money rules are in [money.md](money.md), text and locales in [i18n.md](i18n.md), the client API in [client-api.md](client-api.md).

## What belongs here

- Zod request schemas, enums, error names, entity types, `Numeric`, `Localized`, the rich-text extension list, Socket.IO event names and payload types.
- Not here: React, NestJS, services, the database client, secrets, `process.env` reads, and Node APIs (`fs`, `Buffer`, `node:crypto`) in code the web imports.
- Declare every dependency in the package's own `package.json`. Tiptap packages must have the same version as in the web app.
- Change contracts additively. A browser tab opened before a deploy still talks to the new API.
- After changing shared, typecheck the dependents: `pnpm exec turbo run typecheck --filter=...@app/share`.

## Entry points and bundle size

- The root `index.ts` is for light, widely used things only. Do not add heavy or optional modules to it.
- A heavy or optional module has no barrel. Import its file directly, for example `@share/rich-text/rich-text-extensions`.
- A file imported by the web stays small. `rich-text-extensions.ts` is the extension list and nothing else.
- Server-only modules (`rich-text/html.ts`) say so in their doc comment and are never imported by the web.
- Keep `"sideEffects": false` in the package's `package.json`, so an unused re-export does not reach the client. A file that must run on import is listed in `sideEffects` explicitly. It is a bundler convention, not part of npm: webpack, rspack, and esbuild honor it (checked by building), Turbopack is unverified. After changing it, compare the web build size before and after. If the bundler ignores the flag, keep the root `index.ts` free of heavy re-exports such as `db`.

## Types between api and web

- One entity file per table, one line: `export type User = InferSelectModel<typeof users>`, imported with `import type` so the web does not bundle Drizzle. No `Omit` and no column types written by hand.
- Give enum and `jsonb` columns their type in the table: `pgEnum("user_role_enum", Role)` from a TypeScript enum, `jsonb("meta").$type<StoredFileMeta>()`. The entity then carries `Role` and `StoredFileMeta` by itself. The jsonb shape types live in the entity file and the schema imports them with `import type`. A `$type` change does not change the migration.
- An entity is what a plain query returns, without relations. Type a loaded relation where the query is, as the service return type: `User & { avatar: StoredFile | null }`. A forgotten `with` is then a compile error.
- An entity is not the API contract. The controller decides what is sent, and the client API types that, see [client-api.md](client-api.md).
- Secrets are never selected. Take the columns without the secret, `const { password, ...userColumns } = getTableColumns(users)` and `db.select(userColumns)`, or `columns: { password: false }` in a relational query. A nested `with: { sender: true }` loads every column of the relation, so exclude there too. Cover it with a test that walks every controller response and fails on keys such as `password`, `token`, `secret`, `hash`.
- When visibility depends on the role, use separate endpoints with their own response types (`user/retrieve`, `admin/user/retrieve`), or make the field optional in the response type. The web shows a field when it is present and does not repeat the permission check. Test every endpoint with every role.
- Over the network `Date` and `bigint` are strings and `numeric` is a string. The web types responses as `Serialized<T>`.
- The web and the client library import only types from `drizzle-orm*` and `@share/db*`. Turn on `verbatimModuleSyntax` in their tsconfig and add the rule below. Do not alias `drizzle-orm` to a shim in the Next config: type imports are erased, and a shim hides server code in the client instead of failing.
- A request schema is defined once here and used by the form and by the controller. Its issue messages are translation keys, see [i18n.md](i18n.md).

```js
{
  files: ["apps/web/**/*.{ts,tsx}", "libs/client/**/*.{ts,tsx}"],
  rules: {
    "no-restricted-imports": "off", // the base rule cannot tell type imports apart
    "@typescript-eslint/no-restricted-imports": ["error", {
      paths: [
        { name: "decimal.js", message: "Import `Numeric` from `@share/numeric` instead." },
        { name: "drizzle-orm", allowTypeImports: true, message: "The web may only import types from drizzle-orm." },
      ],
      patterns: [
        { group: ["drizzle-orm/*"], allowTypeImports: true, message: "The web may only import types from drizzle-orm." },
        { group: ["@share/db", "@share/db/*"], allowTypeImports: true, message: "Database code is server-only. Use `import type`, or the entities." },
      ],
    }],
  },
}
```
