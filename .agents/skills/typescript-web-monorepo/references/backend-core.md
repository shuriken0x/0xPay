# NestJS backend core

Conventions for NestJS 12 backends in this stack: class layout, providers, lifecycle hooks, validation, scheduling, transactions with Drizzle and pg-boss, and queue workers. Check the installed Nest version in `package.json` before relying on version-specific behavior.

Related: [backend-errors-and-logging.md](backend-errors-and-logging.md) for domain errors and logs, [api-conventions.md](api-conventions.md) for routes and the HTTP error contract.

Contents: [Class layout](#class-layout) · [Providers and DI](#providers-and-di) · [Lifecycle hooks](#lifecycle-hooks) · [Validation](#validation) · [Scheduling](#scheduling) · [Independent persistence tables](#independent-persistence-tables) · [Transactions: Drizzle and pg-boss](#transactions-drizzle-and-pg-boss) · [pg-boss queues and workers](#pg-boss-queues-and-workers)

## Class layout

Members appear in this order, top to bottom:

1. Fields. The logger is the first field: `protected readonly logger = new Logger(ReportService.name)`.
2. The constructor, directly after the fields.
3. Regular methods.
4. Lifecycle hooks, in lifecycle order: `onModuleInit`, `onApplicationBootstrap`, `onModuleDestroy`, `beforeApplicationShutdown`, `onApplicationShutdown`. An init hook sits directly above the destroy hook that undoes it, so setup and teardown are reviewed together.
5. Static factories last, below the hooks: `initialize`, `forRoot`, `forRootAsync`, `forFeature`.

```ts
@Injectable()
export class ReportService implements OnModuleInit, OnModuleDestroy {
  protected readonly logger = new Logger(ReportService.name)

  constructor(protected readonly mq: MQ) {}

  async build(id: string) {}

  async onModuleInit() {}

  async onModuleDestroy() {}
}
```

### Protected constructor and `initialize`

- A class that must be created only by its own factory has a `protected` constructor and a public `static async initialize(...)` that returns a ready instance. `initialize` is the last member of the class.
- The factory is always called `initialize`. Do not name it `create`, `init`, or `build`.
- Provide such a class with `useFactory: () => Class.initialize(options)` and do not call `new` for it anywhere else. Nest cannot construct it from its constructor parameters.
- Use this only when construction needs async work or must be controlled. A class without that need keeps a plain public constructor and has no `initialize`.
- Anything that must already work while `initialize` runs, such as listeners for error events or option checks, goes in the constructor or in `initialize`. Nest runs lifecycle hooks only after the factory has resolved, so a hook is too late. An `error` event emitted during `start()` with no listener attached throws.

`MQ` in `libs/mq` follows this pattern.

## Providers and DI

- Inject through the constructor. Property injection with `@Inject()` is allowed only in abstract base classes, so subclasses do not have to forward constructor parameters (`PresenceGateway` is the example).
- Create external clients and anything that needs async setup with `useFactory`.
- Keep feature modules non-global. `@Global()` is for infrastructure used across the application, such as the queue and presence.
- Resolve a circular dependency by extracting the shared logic into a third provider, not with `forwardRef`.
- A provider, guard, interceptor, or middleware does what its name says. Put an unrelated behavior in its own class.

## Lifecycle hooks

Startup: factory providers resolve, then `onModuleInit`, then `onApplicationBootstrap`, then the application listens. Shutdown: `onModuleDestroy`, then `beforeApplicationShutdown`, then `onApplicationShutdown`.

- Nest awaits async hooks. An error thrown from `onModuleInit` stops the application start. Let startup failures such as a missing queue or a broken worker registration propagate instead of catching them.
- `await` every promise inside a hook. Never leave a promise floating: `await` it, or run it in the background with `void task().catch((error) => this.logger.error(...))`.
- Stop in the destroy hook everything the init hook started (workers, timers, listeners, connections), and wait for work that is in flight.
- Shutdown hooks run on SIGTERM and SIGINT only when the bootstrap code calls `app.enableShutdownHooks()`. Confirm it before relying on a destroy hook.
- Keep hooks thin. Delegate to named methods declared above them.

## Validation

Request data is validated with Zod schemas through Nest's Standard Schema support.

- Pass a schema to the decorator: `@Body({ schema })`, `@Query({ schema })`, or a custom parameter decorator that accepts one, such as `GetFormData(fields, { schema })`. A parameter without a schema is not validated.
- The handler receives the schema output (coerced, defaulted, transformed). Type the parameter with `z.output<typeof schema>`, for example `type UUIDDto = z.output<typeof uuidSchema>`.
- Request schemas that the frontend also needs live in the shared package. Do not duplicate them.
- Validation failures are turned into the API validation error by the global validation pipe. Do not validate manually in controllers.

## Scheduling

- When the application runs as a single instance, `@Cron` and `@Interval` from `@nestjs/schedule` are fine for periodic in-process work with no payload: cache refresh, cleanup, polling, housekeeping.
- Neither waits for the previous run. Make handlers idempotent, guard a slow `@Interval` handler with a running flag so runs do not overlap, and catch and log errors inside the handler.
- Set the time zone explicitly when a schedule depends on it: `timeZone` for `@Cron`, `tz` for `mq.schedule` (default UTC).
- Use pg-boss when the work is a job: it has a payload, is created by a request or by another job, must survive a restart, needs retries or backoff, needs limited concurrency, or must be created inside a transaction. A periodic job that needs any of this uses `mq.schedule`.
- Every instance runs every `@Cron` and `@Interval`. Before the application runs more than one instance, move them to `mq.schedule` or guard them with a lock.

## Independent persistence tables

- A table that represents an independently addressable domain resource and is not only an implementation detail of
  another record always has an `id` primary key and a `createdAt` column stored as PostgreSQL `timestamptz`.
- Use the repository's UUIDv7 primary-key convention for these `id` columns and set `createdAt` at insertion time.
- A dependent table that is always created and consumed as part of a parent may omit `createdAt` when the parent already
  provides the lifecycle timestamp. For example, a `UserProfile` created together with its `User` can rely on the user's
  `createdAt` when the profile has no independent lifecycle.
- Keep technical singleton tables, pure join tables, and other schema infrastructure exceptions explicit in their schema
  comments or feature documentation.

## Transactions: Drizzle and pg-boss

### Drizzle

- Inside `db.transaction(async (tx) => ...)` use only `tx`. The outer database handle runs on another connection, outside the transaction.
- Pass the transaction explicitly to every collaborator that must take part in it. Do not open an implicit transaction inside a helper that may be called from within one.
- Run effects that cannot be rolled back (Socket.IO emits, cache invalidation, outgoing HTTP calls, email) after the transaction commits, never inside the callback, because the callback can still throw.
- Background jobs are the opposite case: create them inside the transaction, as below.

### Enqueue with `db`

`db` is optional in the pg-boss types, so the compiler does not remind you. A `send` inside a transaction without `db` is a bug.

- Pass the Drizzle transaction as the `db` option: `db: fromDrizzle(tx, sql)`. `fromDrizzle` is exported by `pg-boss`, and `sql` comes from `drizzle-orm`. The job then commits or rolls back together with the data. `node-postgres`, `postgres-js`, and `bun-sql` drivers are supported.
- Without `db`, `send` uses the pg-boss connection pool, which is separate from the Drizzle pool. The job can then be visible to a worker before the transaction commits, or stay in the queue after a rollback.
- `await` the `send` inside the callback.
- Do not enqueue after the commit "to be safe": a crash between the commit and `send` loses the job.
- Omit `db` only when the job must exist whatever happens to the surrounding data, or when there is no surrounding transaction. This is rare. Send it outside the transaction and add a one-line comment that says why. Without the comment it reads as a bug.
- `send`, `insert`, `fetch`, and `complete` accept `db`. Check the options type of any other method before assuming.
- The Drizzle transaction and the pg-boss schema must be in the same PostgreSQL database.
- The queue must already exist: declare it at startup and never rely on `send` to create it. The pg-boss 12.37 release notes describe a `COMMIT`-time foreign key violation (`23503`) for a `send` in a `db` transaction when the queue is gone.
- A handler's own database writes and the completion of its job are not atomic. Delivery is at-least-once, so keep handlers idempotent. pg-boss offers transactional workers for the atomic case, and the ORM adapters do not apply to them.

```ts
import { sql } from "drizzle-orm"
import { fromDrizzle } from "pg-boss"

await db.transaction(async (tx) => {
  const [order] = await tx.insert(orders).values(input).returning()
  // The job commits or rolls back together with the order
  await this.mq.send(OrderQueues.notify, { orderId: order.id }, { db: fromDrizzle(tx, sql) })
})
// Socket.IO emits and cache invalidation run here, after the commit
```

## pg-boss queues and workers

### MQ is PgBoss

In this repository `MQ` (`libs/mq`) is `class MQ extends PgBoss`: the same object with the same methods, options, and types. Treat the pg-boss documentation as the `MQ` API. Do not look for `MQ`-specific methods and do not add helpers that only rename pg-boss methods.

`MQ` adds only:

- Nest lifecycle: it logs pg-boss `warning` and `error` events and stops gracefully when the module is destroyed (`close: true`, `graceful: true`, `timeout: 5s`).
- `MQ.initialize`: builds the connection, calls `start()`, then runs the feature declaration function.
- The `MQWork` decorator and `MQExplorer` for static workers.

The `MQ` constructor is protected. Get the instance only by injecting `MQ` through Nest (`MQModule.forRoot`). Do not call `new PgBoss`, `start()`, or `stop()` in a feature. Use pg-boss option and payload types (for example `WorkOptions`) with `MQ` as they are.

### Send and delivery semantics

- `send` resolves to the job id or `null`. `null` means a singleton or throttle rule suppressed the job. It is not an error and does not mean the queue is missing. Do not assume an id. Use `singletonKey` and `singletonSeconds` for deduplication and throttling.
- Delivery is at-least-once, so workers must be idempotent. A failed job is retried (`retryLimit`, default 2). A job that stays active longer than `expireInSeconds` (default 900) is retried even if its handler is still running. Set `expireInSeconds` above the worst-case handler time in the queue declaration.
- Handlers receive an array of jobs, even with `batchSize: 1`. `MQExplorer` logs a handler error and rethrows it, so a thrown error fails the job and triggers a retry. Do not catch and swallow an error that should retry.
- Shutdown gives handlers 5 seconds. A job that is still running then is failed at once (retried if it has retries left), but its handler is not stopped and can still finish its side effects (checked on pg-boss 12.41). Another instance can run the retry at the same time, so idempotency must hold for concurrent runs, not only repeated ones. Keep handlers short or resumable.

### Queue ownership

- Keep queue names, typed job payloads, default options, declaration, schedules, and dead-letter policy in the feature that owns the job.
- Keep the application queue registry as a composition root. It calls feature declaration functions and does not contain unrelated queue names or feature-specific options.
- Do not repeat queue-name string literals in producers, workers, gateways, schedules, or tests. Import the feature queue contract.
- Keep the queue contract close to its worker and producer. A shared MQ library should own integration mechanics, not business queues.

### Declaring a queue

The feature owns the contract and the declaration. The application registry only calls it.

```ts
// orders.queues.ts
export type OrderNotify = { orderId: string }
export const orderNotify = defineQueue<OrderNotify>("order.notify")

export async function declareOrderQueues(mq: MQ) {
  const options = { retryLimit: 5, retryBackoff: true }
  await mq.createQueue(orderNotify.name, options)
  await mq.updateQueue(orderNotify.name, options) // createQueue does not update an existing queue
}

// worker, in a provider
@MQWork(orderNotify)
async notify(jobs: Job<OrderNotify>[]) {}

// producer, inside a transaction
await mq.send(orderNotify.name, { orderId } satisfies OrderNotify, { db: fromDrizzle(tx, sql) })

// application registry
declare: async (mq) => {
  await declareOrderQueues(mq)
}
```

`send` does not check the payload by itself, so keep `satisfies`. Jobs created before a deploy keep the old shape: change payloads additively.

### Declaration and workers

- Use a decorator such as `MQWork` for a fixed worker with static options when the repository provides one.
- Use direct `mq.work` when registration is dynamic, conditional, scheduled, runtime-generated, or requires explicit lifecycle control.
- Every direct `mq.work` call must have a matching `mq.offWork` call during shutdown. Wait for workers to stop before closing the MQ connection.
- Do not register the same queue through both decorator metadata and direct `mq.work`.
- Type payloads at `send`, `work`, and handler boundaries.

### Queue options and changes

- Queue creation should be idempotent, but do not assume `createQueue` updates every option on an existing queue.
- When changing mutable options for an existing queue, read the queue and use the wrapper's update operation. Do not create a second queue under a new spelling to apply an option change.
- Keep retry limits, delay, backoff, batch size, concurrency, retention, and schedule choices beside the queue declaration so the worker and policy can be reviewed together.
- A dead-letter queue is a separate named contract and needs its own declaration and worker when it requires processing.

### Schedules

- `mq.schedule(name, cron, data, options)` creates the schedule or updates an existing one, so calling it on every start is safe. A queue with more than one schedule needs a `key` for each.
- Schedules are stored in the database and stay until `unschedule()` removes them. Deleting the code does not delete the schedule. Call `unschedule` when you remove one.
- Cron has minute precision by default. Seconds need `precision: "second"`. A tick that was missed while no instance ran is skipped unless `missed: "once"` is set.
