FROM node:22-slim
WORKDIR /app
COPY . .
RUN mkdir /data && chown node:node /data
ENV HOST=0.0.0.0 PORT=3000 DB_PATH=/data/shop.db
USER node
EXPOSE 3000
CMD ["node", "--experimental-strip-types", "--experimental-sqlite", "--no-warnings", "src/server.ts"]
