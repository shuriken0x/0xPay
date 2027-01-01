import type { Settings } from "../schema"

export const FRONTEND_PORT = 3000

export type AppService = { name: "api" | "web"; image: string; dockerfile: string }

export function appServices(config: Pick<Settings, "api" | "web">): AppService[] {
  return [
    { name: "api", image: config.api.image, dockerfile: "apps/api/Dockerfile" },
    { name: "web", image: config.web.image, dockerfile: "apps/web/Dockerfile" },
  ]
}

export function selectServices(config: Pick<Settings, "api" | "web">, names: string[]): AppService[] {
  const services = appServices(config)
  if (!names.length) return services
  const unknown = names.filter((name) => !services.some((service) => service.name === name))
  if (unknown.length) {
    throw new Error(`Unknown services: ${unknown.join(", ")}. Available: ${services.map((s) => s.name).join(", ")}`)
  }
  return services.filter((service) => names.includes(service.name))
}
