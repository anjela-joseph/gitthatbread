FROM node:22-slim
ENV NODE_ENV=production DB_PATH=/data/gtb.sqlite
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
RUN mkdir -p /data && chown -R node:node /data /app
USER node
VOLUME /data
EXPOSE 3000
CMD ["node", "--no-warnings", "server.js"]
