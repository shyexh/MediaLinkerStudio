FROM node:20-alpine

ENV TZ=Asia/Shanghai \
    ML_DATA_DIR=/app/data \
    ML_RUNTIME=docker \
    NODE_ENV=production

WORKDIR /app
COPY package.json server.js ./
COPY src ./src
COPY public ./public

RUN mkdir -p /app/data && apk add --no-cache tzdata

VOLUME ["/app/data"]
EXPOSE 8091
STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:8091/__health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
