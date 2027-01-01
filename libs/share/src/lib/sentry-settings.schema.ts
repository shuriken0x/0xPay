import { z } from "zod"

const optionalNonEmptyString = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().min(1).optional(),
)

const optionalHttpUrl = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.url({ protocol: /^https?$/ }).optional(),
)

export const sentrySettingsSchema = z.object({
  enabled: z.boolean().default(false),
  environment: z.string().min(1).default("production"),
  release: optionalNonEmptyString,
  apiDsn: optionalHttpUrl,
  webDsn: optionalHttpUrl,
  org: optionalNonEmptyString,
  webProject: optionalNonEmptyString,
  authToken: optionalNonEmptyString,
  url: optionalHttpUrl,
  tracesSampleRate: z.number().min(0).max(1).default(0.1),
  replaysOnErrorSampleRate: z.number().min(0).max(1).default(1),
  replaysSessionSampleRate: z.number().min(0).max(1).default(0),
  sendDefaultPii: z.boolean().default(false),
})

export type SentrySettings = z.infer<typeof sentrySettingsSchema>
