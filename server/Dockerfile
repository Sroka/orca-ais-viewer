FROM node:26-alpine
WORKDIR /repo
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY app/package.json app/
RUN npm ci --workspace @ais/server --omit=dev --ignore-scripts
COPY shared shared
COPY server server
WORKDIR /repo/server
USER node
CMD ["node", "src/main.ts"]
