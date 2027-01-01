#!/bin/sh
set -eu

export IMAGE_TAG="${IMAGE_TAG:-local}"
pnpm --filter @app/devops run build-images --no-push
pnpm --filter @app/devops run deploy --local
