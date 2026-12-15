# One image: the C++ core as a shared library, the built web app, and the FastAPI server that serves both.
# docker compose up  (see docker-compose.yml), then open http://localhost:8000

# 1. The C++ core, tested, as libhisaab.so (built on the same Debian as the server image runs on)
FROM python:3.12-slim-trixie AS core
RUN apt-get update && apt-get install -y --no-install-recommends g++ cmake ninja-build && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY core core
COPY shared shared
RUN cmake -S core -B core/build -G Ninja -DCMAKE_BUILD_TYPE=Release && cmake --build core/build && core/build/hisaab_tests

# 2. The web app (its WebAssembly build of the core is in app/src/core/wasm)
FROM node:24-slim AS app
WORKDIR /src/app
COPY app/package.json app/package-lock.json ./
RUN npm ci
COPY app .
RUN npm run build

# 3. The server
FROM python:3.12-slim-trixie
# postgresql-client: pg_dump for the daily backups (Debian trixie's is version 17, like the database)
RUN apt-get update && apt-get install -y --no-install-recommends libstdc++6 postgresql-client \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 hisaab && mkdir /backups && chown hisaab /backups
WORKDIR /hisaab
COPY server/requirements.txt server/requirements.txt
RUN pip install --no-cache-dir -r server/requirements.txt
COPY server server
COPY --from=core /src/core/build/libhisaab.so core/build/libhisaab.so
COPY --from=app /src/app/dist app/dist
USER hisaab
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=3s CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health')"
CMD ["python", "-m", "uvicorn", "app.main:app", "--app-dir", "server", "--host", "0.0.0.0", "--port", "8000"]
