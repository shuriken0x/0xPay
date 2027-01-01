# DevOps

Keep image, deployment and healthcheck scripts aligned with the `api` and single `web` applications.

- Preserve `deployment.ssh.port` and `rsyncSshArgs` (`DEVOPS_SSH_OPTS`) in all SSH/rsync scripts.
- Always call `ssh.dispose()` before script exit so open SSH sockets do not keep the Node.js event loop alive.
- Verify changes with `pnpm --filter @app/devops run typecheck`, `pnpm --filter @app/devops run lint`, and `pnpm ops:vm:test` (when `/dev/kvm` is available).
