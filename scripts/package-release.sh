#!/usr/bin/env sh
# Builds isbe-proof-<version>.zip from the committed files: what an entity needs to build
# and run ISBE Proof with Docker Compose. Tests, CI and developer files stay out.
#   scripts/package-release.sh <version> <output directory>
set -eu

version="${1:?usage: package-release.sh <version> <output directory>}"
out="${2:?usage: package-release.sh <version> <output directory>}"
name="isbe-proof-${version}"

mkdir -p "$out"
git archive --format=zip --prefix="${name}/" --output="${out}/${name}.zip" HEAD -- \
    Dockerfile \
    .dockerignore \
    docker-compose.yml \
    docker-compose.prod.yml \
    docker-compose.image.yml \
    package.json \
    package-lock.json \
    tsconfig.json \
    tsconfig.build.json \
    .nvmrc \
    src \
    public \
    scripts/setup.mjs \
    branding \
    deploy/pre.env.example \
    deploy/pro.env.example \
    .env.example \
    README.md \
    LICENSE \
    NOTICE \
    SECURITY.md \
    docs/installation.md \
    docs/advanced-installation.md \
    docs/authorise-proof.md \
    docs/pre-pro.md \
    docs/migrating-from-isbe-stamp.md

echo "${out}/${name}.zip"
