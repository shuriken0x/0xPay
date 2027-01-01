# TypeScript core

Conventions for TypeScript code in every app and library of the monorepo, backend and frontend alike. Check the installed TypeScript and `ts-pattern` versions in `package.json` before relying on version-specific behavior.

Related: [backend-core.md](backend-core.md), [frontend-core.md](frontend-core.md).

Contents: [Branching on unions](#branching-on-unions)

## Branching on unions

This applies to unions of literals, discriminated unions, enums, and error or status codes.

1. Use `switch` to branch on one discriminant, and end it with `default: throw new NeverError(value)`. In the default branch the value has type `never`, so adding a union member breaks the build until every switch handles it. At runtime the default also catches values that violate the type: database rows, queue payloads, external API responses, and requests from old clients. `NeverError` takes the unexpected value as `never` (`constructor(value: never)`).
2. The default branch is intentional redundancy. Do not remove it as dead code, and do not replace it with a silent fallback such as `return undefined`.
3. Use `ts-pattern` when the branch depends on more than one field, on a nested shape, or when the branches produce values, as in JSX that renders query or form states. Do not use `match` for a plain `if`/`else` or a switch on one field.
4. End every `match` over a closed union with `.exhaustive()`. It checks completeness at compile time and throws at runtime when nothing matches, so it needs no `NeverError`. Use `.otherwise()` only for open-ended values such as strings and numbers, because on a closed union it silences the compile-time check.
5. Map error or status codes to messages, HTTP statuses, or other values with a `Record<Code, ...>`. TypeScript then requires every key and no branching is needed.

```ts
function label(status: OrderStatus): string {
  switch (status) {
    case "pending":
      return "Pending"
    case "paid":
      return "Paid"
    default:
      throw new NeverError(status)
  }
}
```

```tsx
return match(query)
  .with({ status: "pending" }, () => <Skeleton />)
  .with({ status: "error" }, ({ error }) => <ErrorState error={error} />)
  .with({ status: "success" }, ({ data }) => <List items={data} />)
  .exhaustive()
```