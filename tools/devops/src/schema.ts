import { sentrySettingsSchema } from "@share"
import { z } from "zod"

/** Full image name without a tag, e.g. "registry.gitlab.com/tester/ce/api" */
const image = z.string().regex(/^[^:@\s]+(:\d+)?(\/[^:@\s]+)*$/, "image name without a tag")

const domain = z
  .string()
  .regex(
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/i,
    "domain/hostname without protocol or port (e.g. example.com)",
  )

export const settingsSchema = z.object({
  postgres: z.object({
    host: z.string(),
    port: z.number().int(),
    user: z.string(),
    password: z.string(),
    db: z.string(),
  }),
  redis: z.object({
    host: z.string(),
    port: z.number().int(),
    db: z.number().int(),
  }),
  api: z.object({
    // The first admin, created by the api on start while the database has no admin: its email (the login) and
    // password (8-40 printable ASCII characters, see passwordSchema)
    user: z.email(),
    password: z.string().min(8).max(40),
    sessionSecret: z.string().length(64),
    masterSeed: z.string().regex(/^[0-9a-f]{64}$/i, "masterSeed must be a 64-character hex string"),
    jwtPrivateKey: z.string(),
    image,
  }),
  web: z.object({ domain, image }),
  sentry: sentrySettingsSchema.optional(),
  deployment: z.object({
    projectName: z
      .string()
      .regex(/^[a-z0-9][a-z0-9_-]*$/, "lowercase alphanumeric Compose project name (a-z, 0-9, -, _)"),
    appDir: z.string(),
    ssh: z
      .object({
        host: z.ipv4(),
        port: z.number().int().min(1).max(65535).default(22),
        user: z.string(),
        privateKeyPath: z.string().min(1).optional(),
        password: z.string().min(1).optional(),
      })
      .refine((s) => Boolean(s.privateKeyPath || s.password), {
        message: "Either deployment.ssh.privateKeyPath or deployment.ssh.password must be provided",
      }),
    basicAuth: z.object({
      user: z.string(),
      password: z.string(),
    }),
    restic: z.object({
      local: z.string(),
      password: z.string(),
    }),
    metrics: z.object({
      enabled: z.boolean(),
    }),
  }),
})

export type Settings = z.infer<typeof settingsSchema>
