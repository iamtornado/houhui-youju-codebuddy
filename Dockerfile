FROM node:20-alpine

# ffmpeg 仅用于在构建/启动时把随仓 WAV 合成样例转码为 MP3/M4A；
# 应用本身不调用任何外部模型、不访问网络。
RUN apk add --no-cache ffmpeg

WORKDIR /app

COPY package.json ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts
COPY samples ./samples
COPY docs ./docs

# 生成/校验合成样例并构建哈希清单；仅在 samples/ 目录内操作。
RUN node scripts/prepare-samples.js

# 容器监听 0.0.0.0 仅供端口映射；真实模式要求环回监听，
# 因此容器/跨机运行只能使用离线合成样例，不设置任何模型地址或凭据。
ENV HOST=0.0.0.0
ENV ALLOW_CONTAINER_BIND=1
ENV PORT=3000

EXPOSE 3000

CMD ["node", "src/server.js"]
