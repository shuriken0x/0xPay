# MQ library

`libs/mq` is the shared PostgreSQL-backed pg-boss integration. It owns the `MQ` class, Nest dynamic module, decorator metadata, and `MQExplorer`. It does not own business queue names or feature payloads.

## MQ is PgBoss

`MQ` is `class MQ extends PgBoss`, so it is interchangeable with `PgBoss` everywhere: the same methods, options, and types. Do not override or rename pg-boss methods and do not add `MQ`-specific variants of them. The class adds only the Nest lifecycle (logging of pg-boss `warning` and `error` events, graceful stop on module destroy) and the static `MQ.initialize`. The constructor is protected: instances are created only by `MQModule.forRoot`.

## Extension points

- `MQModule.forRoot` starts one pg-boss instance, calls the supplied declaration function, and exports `MQ`.
- `defineQueue<Payload>(name)` ties a queue name to its payload type. `MQWork(queue, options)` stores static worker metadata on a provider method, and a handler with a different payload type does not compile.
- `MQExplorer` discovers `MQWork` methods and calls `mq.work` in `onApplicationBootstrap`, once per provider instance.
- Direct `mq.work`, `mq.offWork`, `mq.schedule`, `createQueue`, and `updateQueue` calls remain available through `MQ` for feature-specific lifecycle and queue policies.

Keep business queue contracts and declarations in the consuming API feature. Do not add application-specific queue names to this library. Preserve idempotent startup and graceful shutdown when changing the class or explorer. Producer and worker rules (transactional `send` with `db`, `null` results, idempotency) are in the transactions and pg-boss sections of `backend-core.md` in the `typescript-web-monorepo` skill.