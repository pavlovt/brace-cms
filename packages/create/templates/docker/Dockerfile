# A template for your own project, not a published image: put it next to your package.json and
# cms.config.ts. See docs/guide/deployment.md.
FROM node:24-slim

WORKDIR /app
COPY . .
RUN npm install --omit=dev --no-audit --no-fund

# the database, uploads and backups live in /data: mount a volume there
ENV CMS_DB=/data/cms.db PORT=8080
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 8080

CMD ["npx", "brace-cms"]
