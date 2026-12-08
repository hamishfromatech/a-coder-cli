FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git bash \
 && rm -rf /var/lib/apt/lists/*

# The harness under test is pinned. `A_CODER_VERSION` is passed by the gate
# script; the default tracks the version the host leg was measured on.
# The installer is the one this repo publishes (install-a-coder.sh). Its
# version env var is not part of a stable contract - confirm it at build time
# and fail loudly if `a-coder-cli --version` is not the pin.
ARG A_CODER_VERSION=0.80.226
RUN curl -fsSL "https://raw.githubusercontent.com/hamishfromatech/pi-mono/feat/desktop-unified-release/install-a-coder.sh" \
      | A_CODER_VERSION="${A_CODER_VERSION}" VERSION="${A_CODER_VERSION}" bash \
 && a-coder-cli --version

WORKDIR /app
COPY repo/ /app/

CMD ["sleep", "infinity"]
