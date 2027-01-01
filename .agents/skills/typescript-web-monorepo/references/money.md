# Money, balances, and payouts

Read this before changing amount columns, balances, ledger entries, accruals, withdrawals, or on-chain transfers. The general rules are in the "Money and decimal amounts" section of `SKILL.md`.

Contents: [Working with Numeric](#working-with-numeric) · [Columns](#columns) · [Reading and writing](#reading-and-writing) · [Balances and ledger](#balances-and-ledger) · [Payouts and deposits](#payouts-and-deposits) · [Migrations and tests](#migrations-and-tests)

## Working with Numeric

`Numeric` is a configured `decimal.js` clone. Use it directly and do not wrap it in another class.

- Compare with `eq`, `gt`, `gte`, `lt`, `lte`, or `cmp`. Operators compile but are wrong: `new Numeric("10") > new Numeric("9")` is `false` because both become strings, and `===` compares object identity.
- Calculate with `plus`, `minus`, `times`, and `div`. `a + b` concatenates strings.
- The constructor accepts floats, `"NaN"`, `"Infinity"`, and `"0x1f"`. It is not validation: parse untrusted input with `zNumeric()`.
- The default rounding is half-up and applies silently to `toFixed(n)` and to division. Round money with `roundTo` and an explicit mode.
- `precision: 78` counts significant digits, not decimal places.
- An amount without its asset has no meaning. Pass `assetId` along with it and never add amounts of different assets.

## Columns

Define amount columns through shared helpers so precision does not drift between tables.

| Value | Column |
| --- | --- |
| Amount in major units | `numeric(38, 18)`: 20 integer digits, 18 decimal places |
| Raw on-chain units | `numeric(78, 0)` with `mode: "bigint"` |
| Rate or percentage | `numeric` with a scale chosen for the business rule |

- Never use `real`, `doublePrecision`, the PostgreSQL `money` type, or `numeric` with `mode: "number"`.
- PostgreSQL `numeric` accepts `'NaN'`, and `NaN` is greater than every number, so `amount >= 0` lets it through. Exclude it in a check constraint.

```ts
import { sql } from "drizzle-orm"
import { check, numeric, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core"

export const amountColumn = () => numeric({ precision: 38, scale: 18 })

export const balances = pgTable(
  "balances",
  {
    userId: uuid().notNull(),
    assetId: uuid().notNull(),
    amount: amountColumn().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.assetId] }),
    check("balances_amount_valid", sql`${t.amount} >= 0 and ${t.amount} <> 'NaN'`),
  ],
)

export const ledgerEntries = pgTable(
  "ledger_entries",
  {
    id: uuid().primaryKey().default(sql`uuidv7()`),
    userId: uuid().notNull(),
    assetId: uuid().notNull(),
    // Signed: positive credits, negative debits
    amount: amountColumn().notNull(),
    idempotencyKey: text().notNull().unique(),
  },
  (t) => [check("ledger_entries_amount_valid", sql`${t.amount} <> 0 and ${t.amount} <> 'NaN'`)],
)
```

## Reading and writing

- Drizzle returns `numeric` as a string padded to the column scale, such as `"10.500000000000000000"`. Never compare these strings with `===`. Response schemas use `zNumeric()`, which returns the canonical form.
- PostgreSQL rounds extra decimal places half-up without an error. Before writing a calculated value, apply `roundTo` with the intended mode and the asset's decimal places.
- `sql<T>` is only a type annotation and converts nothing. Type numeric expressions as `sql<string>`.
- `sum` over no rows is `null`. Use ``sql<string>`coalesce(sum(${ledgerEntries.amount}), 0)` ``.
- Sum and compare large sets in SQL instead of loading rows to add them in JavaScript.
- `bigint` does not survive `JSON.stringify`. Turn it into a string for API responses and job payloads.

## Balances and ledger

- The ledger is append-only. Correct a mistake with a new reversing entry, never with `update` or `delete`.
- Every balance change writes a ledger entry and updates the balance in the same transaction. No other code writes `balances`.
- The idempotency key comes from the business event, such as `invoice:<invoiceId>` or `deposit:<chainId>:<txHash>:<logIndex>`. Never generate a random key per attempt.
- A debit is a conditional update. Reading the balance, checking it in JavaScript, and writing the result is a race.
- When one transaction touches several balances, apply them in a stable order (`userId`, then `assetId`) to avoid deadlocks. Use `.for("update")` only when the decision cannot be expressed in the `where` clause.
- Create follow-up jobs in the same transaction with `db: fromDrizzle(tx, sql)`, as described in [backend-core.md](backend-core.md).
- The example relies on the default `read committed` isolation level.

`Tx` is the Drizzle transaction type of the application. The errors are typed domain errors from the feature's `<domain>.exceptions.ts`.

```ts
export async function applyEntry(tx: Tx, entry: typeof ledgerEntries.$inferInsert): Promise<boolean> {
  const { userId, assetId, idempotencyKey } = entry
  const amount = new Numeric(entry.amount)
  if (!amount.isFinite() || amount.isZero() || amount.decimalPlaces() > 18) throw new InvalidAmountError()

  const [inserted] = await tx
    .insert(ledgerEntries)
    .values(entry)
    .onConflictDoNothing({ target: ledgerEntries.idempotencyKey })
    .returning({ id: ledgerEntries.id })

  if (!inserted) {
    const [existing] = await tx.select().from(ledgerEntries).where(eq(ledgerEntries.idempotencyKey, idempotencyKey))
    // The same key with different data is a bug in the caller, not a retry
    const isSame = existing.userId === userId && existing.assetId === assetId && amount.eq(existing.amount)
    if (!isSame) throw new IdempotencyConflictError()
    return false
  }

  if (amount.gt(0)) {
    await tx
      .insert(balances)
      .values({ userId, assetId, amount: entry.amount })
      .onConflictDoUpdate({
        target: [balances.userId, balances.assetId],
        set: { amount: sql`${balances.amount} + excluded.amount` },
      })
    return true
  }

  const debit = amount.abs().toFixed()
  const [updated] = await tx
    .update(balances)
    .set({ amount: sql`${balances.amount} - ${debit}` })
    .where(and(eq(balances.userId, userId), eq(balances.assetId, assetId), gte(balances.amount, debit)))
    .returning({ userId: balances.userId })
  // Throwing rolls back the ledger entry too
  if (!updated) throw new InsufficientBalanceError()
  return true
}
```

## Payouts and deposits

A blockchain or payment provider call cannot be rolled back and must not run inside a database transaction. Jobs are delivered at least once.

- Create the withdrawal, debit the balance, and enqueue the job in one transaction.
- Keep an explicit status, for example `pending`, `signed`, `broadcast`, `confirmed`, `failed`. Change it with a conditional update on the previous status.
- Sign first, persist the signed transaction and its hash, then broadcast. A retry rebroadcasts the same signed transaction and never builds a second one.
- A timeout does not mean failure. Check the chain or the provider before retrying or refunding.
- Refund only a proven failure, as a new ledger entry with its own idempotency key.
- Credit a deposit only after the number of confirmations configured for that network.

## Migrations and tests

- Never reduce the precision or scale of a column that holds amounts: existing values are rounded or the migration fails.
- Read the generated SQL of every migration that touches money.
- Test balance code against real PostgreSQL, not mocks: a repeated key, an insufficient balance, and concurrent debits of one balance.
- Check regularly that each balance equals the sum of its ledger entries, and alert on a difference instead of fixing it silently.
