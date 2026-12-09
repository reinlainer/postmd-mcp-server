# 원격(streamable HTTP) 서버 이미지. stdio 로 쓰는 사람은 이 이미지가 필요 없다 —
# npx 로 바로 돌아간다.
FROM node:22-alpine

WORKDIR /app

# 의존성 먼저. 소스만 바뀔 때 이 층을 다시 받지 않는다.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# 패키지 관리자는 위의 설치에만 쓰고 서버는 node 로 바로 뜬다. 바탕 이미지의 npm 은 자기 안에 의존성을
# 싣고 다니는데, 이미지 점검에서 그 사본(cross-spawn 등)이 취약 판으로 잡혔고 바탕 이미지를 새로 받아도
# npm 이 고치기 전에는 빠지지 않았다. 돌 때 쓰지 않는 것을 들고 있을 이유가 없어 지운다.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg

COPY src ./src

# 루트로 돌릴 이유가 없다. node 사용자는 베이스 이미지에 이미 있다.
USER node

ENV NODE_ENV=production
ENV PORT=8080
EXPOSE 8080

CMD ["node", "src/http.js"]
