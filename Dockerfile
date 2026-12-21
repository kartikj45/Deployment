FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json ./
COPY server/package.json ./server/
COPY web/package.json ./web/

# Resolve Linux native optional deps (Rollup/Tailwind/LightningCSS) and devDependencies cleanly
RUN NODE_ENV=development npm install --no-audit --no-fund

COPY . .

RUN rm -f web/tsconfig.tsbuildinfo server/tsconfig.tsbuildinfo && npm run build

ENV NODE_ENV=production
ENV PORT=4000

EXPOSE 4000

CMD ["npm", "start"]
