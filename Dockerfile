# Verified against the official Node.js release list and Docker Hub on 2026-12-07.
# This is the multi-platform OCI index digest, not one architecture's image hash.
FROM node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f

WORKDIR /app

# Railway mounts the persistent volume as root. No permission migration or
# recursive ownership changes are performed on existing private records.
USER root

# The build context is allowlisted by .dockerignore. Credentials and runtime
# state are supplied separately and never copied into the image.
COPY updater.cjs bootstrap.json ./
RUN node --check updater.cjs
RUN node -e "require('./updater.cjs').validateBundle(JSON.parse(require('node:fs').readFileSync('bootstrap.json', 'utf8')))"

ENV NODE_ENV=production \
    PET_CRACKERS_DATA_DIR=/data \
    PET_CRACKERS_LOCK_DIR=/run/pet-crackers \
    PET_CRACKERS_RETAIN_VERSIONS=3

STOPSIGNAL SIGTERM
CMD ["node", "updater.cjs"]
