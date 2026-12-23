FROM node:24-bookworm-slim
WORKDIR /app
COPY --chown=node:node . .
RUN mkdir -p /data/backups && chown -R node:node /data
USER node
ENV HOST=0.0.0.0 PORT=8080 KOT_DB=/data/restaurant.sqlite KOT_BACKUPS=/data/backups KOT_DEMO=1 KOT_BILLING=1
EXPOSE 8080
VOLUME ["/data"]
CMD ["node","server.mjs"]
