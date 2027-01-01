import { describe, expect, it } from "vitest"
import {
  buildAutoUpgradesConfig,
  buildFail2banJailConfig,
  buildSshHardeningConfig,
  buildSysctlConfig,
  mergeDockerDaemonConfig,
  shellSingleQuote,
  validateSwapSize,
} from "./setup"

describe("setup helpers", () => {
  describe("buildSshHardeningConfig", () => {
    it("omits Port, PasswordAuthentication, and PermitRootLogin by default", () => {
      const config = buildSshHardeningConfig()

      expect(config).not.toMatch(/^Port\s/m)
      expect(config).not.toContain("PasswordAuthentication")
      expect(config).not.toContain("PermitRootLogin")
      expect(config).toContain("MaxAuthTries 3")
      expect(config).toContain("UseDNS no")
      expect(config).toContain("ClientAliveInterval 60")
      expect(config.endsWith("\n")).toBe(true)
    })

    it("includes Port when sshPort is provided", () => {
      const config = buildSshHardeningConfig({ sshPort: 2222 })

      expect(config.startsWith("Port 2222\n")).toBe(true)
      expect(config).not.toContain("PasswordAuthentication")
      expect(config).not.toContain("PermitRootLogin")
    })

    it("throws on invalid SSH ports", () => {
      expect(() => buildSshHardeningConfig({ sshPort: 0 })).toThrow()
      expect(() => buildSshHardeningConfig({ sshPort: 65536 })).toThrow()
      expect(() => buildSshHardeningConfig({ sshPort: -1 })).toThrow()
      expect(() => buildSshHardeningConfig({ sshPort: 22.5 })).toThrow()
    })
  })

  describe("buildSysctlConfig", () => {
    it("includes Redis overcommit and BBR settings", () => {
      const config = buildSysctlConfig()

      expect(config).toContain("vm.overcommit_memory = 1")
      expect(config).toContain("vm.swappiness = 10")
      expect(config).toContain("net.core.default_qdisc = fq")
      expect(config).toContain("net.ipv4.tcp_congestion_control = bbr")
      expect(config).toContain("net.core.somaxconn = 4096")
      expect(config.endsWith("\n")).toBe(true)
    })
  })

  describe("buildFail2banJailConfig", () => {
    it("configures sshd jail with the provided port and systemd backend", () => {
      const config = buildFail2banJailConfig(2222)

      expect(config).toContain("[sshd]")
      expect(config).toContain("enabled = true")
      expect(config).toContain("port = 2222")
      expect(config).toContain("backend = systemd")
      expect(config.endsWith("\n")).toBe(true)
    })
  })

  describe("buildAutoUpgradesConfig", () => {
    it("enables periodic package list updates and unattended upgrades", () => {
      const config = buildAutoUpgradesConfig()

      expect(config).toContain('APT::Periodic::Update-Package-Lists "1";')
      expect(config).toContain('APT::Periodic::Unattended-Upgrade "1";')
      expect(config.endsWith("\n")).toBe(true)
    })
  })

  describe("mergeDockerDaemonConfig", () => {
    it("adds log-driver and log-opts for empty or {} input", () => {
      const fromEmpty = mergeDockerDaemonConfig("")
      expect(fromEmpty.changed).toBe(true)
      expect(JSON.parse(fromEmpty.json)).toEqual({
        "log-driver": "json-file",
        "log-opts": {
          "max-size": "10m",
          "max-file": "5",
        },
      })

      const fromObj = mergeDockerDaemonConfig("{}")
      expect(fromObj.changed).toBe(true)
      expect(JSON.parse(fromObj.json)).toEqual({
        "log-driver": "json-file",
        "log-opts": {
          "max-size": "10m",
          "max-file": "5",
        },
      })
    })

    it("preserves existing insecure-registries and other log-opts keys", () => {
      const result = mergeDockerDaemonConfig(
        JSON.stringify({
          "insecure-registries": ["10.0.2.2:5000"],
          "log-opts": {
            tag: "{{.Name}}",
          },
        }),
      )

      expect(result.changed).toBe(true)
      expect(JSON.parse(result.json)).toEqual({
        "insecure-registries": ["10.0.2.2:5000"],
        "log-driver": "json-file",
        "log-opts": {
          tag: "{{.Name}}",
          "max-size": "10m",
          "max-file": "5",
        },
      })
    })

    it("returns changed: false when run again on its own output", () => {
      const first = mergeDockerDaemonConfig('{"insecure-registries":["10.0.2.2:5000"]}')
      const second = mergeDockerDaemonConfig(first.json)

      expect(first.changed).toBe(true)
      expect(second.changed).toBe(false)
      expect(second.json).toBe(first.json)
    })

    it("throws on invalid JSON", () => {
      expect(() => mergeDockerDaemonConfig("{invalid json")).toThrow()
    })
  })

  describe("validateSwapSize", () => {
    it("accepts valid sizes and normalizes to uppercase", () => {
      expect(validateSwapSize("2G")).toBe("2G")
      expect(validateSwapSize("256m")).toBe("256M")
      expect(validateSwapSize("1024M")).toBe("1024M")
      expect(validateSwapSize(" 4g ")).toBe("4G")
    })

    it("rejects invalid or unsafe values", () => {
      expect(() => validateSwapSize("0G")).toThrow()
      expect(() => validateSwapSize("abc")).toThrow()
      expect(() => validateSwapSize("2G; rm -rf /")).toThrow()
      expect(() => validateSwapSize("-2G")).toThrow()
    })
  })

  describe("shellSingleQuote", () => {
    it("wraps values in single quotes and escapes embedded single quotes", () => {
      expect(shellSingleQuote("/srv/app")).toBe("'/srv/app'")
      expect(shellSingleQuote("a'b")).toBe("'a'\\''b'")
    })
  })
})
