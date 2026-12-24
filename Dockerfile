FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/payment-detective/package.json packages/payment-detective/
COPY demo/package.json demo/
RUN npm ci --ignore-scripts
COPY packages packages
COPY demo demo
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/packages/payment-detective/package.json packages/payment-detective/
COPY --from=build /app/packages/payment-detective/dist packages/payment-detective/dist
COPY --from=build /app/demo/package.json demo/
COPY --from=build /app/demo/dist demo/dist
COPY --from=build /app/demo/public demo/public
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- "http://127.0.0.1:${PORT:-3000}/healthz" || exit 1
CMD ["node", "demo/dist/main.js"]
