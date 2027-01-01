# Raw SQL

Use the Drizzle query builder for ordinary queries. Write SQL with the `sql` template when the builder makes the query harder to read, such as for aggregates, CTEs, and time series.

- Put `// language=postgresql` above every SQL template longer than 3 lines. ESLint enforces this.
- Pass values only through the `sql` template. Never build SQL by joining strings.
- `sql<T>` and `db.execute` results are not converted or checked at runtime. Type them as the driver returns them.

## Several parameters: one JSON record

When a query takes several related parameters, or uses one of them more than once, pass them as one JSON object, turn it into a record, and read fields by name.

```ts
const params = { userId, from, to }

// language=postgresql
const query = sql`
  SELECT o.id
  FROM orders o
  CROSS JOIN jsonb_to_record(${JSON.stringify(params)}::jsonb)
    AS p("userId" uuid, "from" timestamptz, "to" timestamptz)
  WHERE o."userId" = p."userId"
    AND o."createdAt" >= p."from" AND o."createdAt" < p."to"
`
```

- A key that is missing or misspelled becomes `NULL` without an error, and the query returns nothing or the wrong rows. Quote the names in the column list exactly as the object keys, and cover the query with a test that expects specific rows.
- A `NULL` or missing value must never widen access. Do not write `p."userId" IS NULL OR ...` for user data.
- `JSON.stringify` drops `undefined` and throws on `bigint`. Turn a `bigint` into a string.
- For one or two parameters used once, put them in the template directly.

## Time ranges

- Use the shared time range schema (`from`, `to`, `interval`). The range is half-open, `[from, to)`.
- A time series that must show empty periods builds them with `generate_series` and `left join`s the data. Filters on the joined table belong in `on`, not in `where`.
- Pass the time zone to `date_trunc` and `generate_series` explicitly.
- Limit the number of buckets a request can produce.