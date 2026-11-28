FROM oven/bun:1.4.5-alpine

WORKDIR /application

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY infrastructure ./infrastructure

ENV TZ=UTC

USER bun

CMD ["bun", "src/main.ts"]
