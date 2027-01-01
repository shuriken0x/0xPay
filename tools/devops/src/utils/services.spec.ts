import { describe, expect, it } from "vitest"
import { appServices, selectServices } from "./services"

const config = {
  api: {
    user: "admin@example.com",
    password: "Password123!",
    sessionSecret: "a".repeat(64),
    masterSeed: "b".repeat(64),
    jwtPrivateKey: "key",
    image: "registry.example.com/app/api",
  },
  web: {
    domain: "example.com",
    image: "registry.example.com/app/web",
  },
  deployment: {
    projectName: "demo",
  },
}

describe("services", () => {
  it("lists api and web appServices with matching dockerfiles", () => {
    expect(appServices(config)).toEqual([
      { name: "api", image: "registry.example.com/app/api", dockerfile: "apps/api/Dockerfile" },
      { name: "web", image: "registry.example.com/app/web", dockerfile: "apps/web/Dockerfile" },
    ])
  })

  it("returns all services when selectServices receives an empty array", () => {
    expect(selectServices(config, []).map((s) => s.name)).toEqual(["api", "web"])
  })

  it("selects only api when requested", () => {
    expect(selectServices(config, ["api"]).map((s) => s.name)).toEqual(["api"])
  })

  it("selects only web when requested", () => {
    expect(selectServices(config, ["web"]).map((s) => s.name)).toEqual(["web"])
  })

  it("throws on unknown service name", () => {
    expect(() => selectServices(config, ["backend"])).toThrow(/Unknown services: backend/)
  })
})
