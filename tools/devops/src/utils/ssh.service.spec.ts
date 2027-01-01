import { afterEach, describe, expect, it } from "vitest"
import { rsyncSshArgs } from "./ssh.service"

describe("rsyncSshArgs", () => {
  const originalSshOpts = process.env.DEVOPS_SSH_OPTS

  afterEach(() => {
    if (originalSshOpts === undefined) {
      delete process.env.DEVOPS_SSH_OPTS
    } else {
      process.env.DEVOPS_SSH_OPTS = originalSshOpts
    }
  })

  it("includes -o StrictHostKeyChecking=accept-new when DEVOPS_SSH_OPTS is unset", () => {
    delete process.env.DEVOPS_SSH_OPTS

    expect(rsyncSshArgs({ port: 22 })).toBe("ssh -p 22 -o StrictHostKeyChecking=accept-new")
  })

  it("appends DEVOPS_SSH_OPTS and adds accept-new when StrictHostKeyChecking is not configured", () => {
    process.env.DEVOPS_SSH_OPTS = "-o ConnectTimeout=10"

    expect(rsyncSshArgs({ port: 2222 })).toBe("ssh -p 2222 -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new")
  })

  it("does not add accept-new when DEVOPS_SSH_OPTS already configures StrictHostKeyChecking", () => {
    process.env.DEVOPS_SSH_OPTS = "-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null"

    expect(rsyncSshArgs({ port: 2222 })).toBe("ssh -p 2222 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null")
  })
})
