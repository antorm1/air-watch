# ---- Stage 1: build the React frontend ----
FROM node:20-slim AS frontend-build
WORKDIR /build
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm install
COPY frontend/ ./
RUN npm run build

# ---- Stage 2: python API + static frontend ----
FROM python:3.12-slim AS api
ENV PYTHONUNBUFFERED=1 \
    PORT=8000 \
    DB_PATH=/data/airwatch.db \
    FRONTEND_DIST=/app/frontend/dist

WORKDIR /app

# Backend deps
COPY backend/requirements.txt ./backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt

# Backend source
COPY backend/ ./backend/

# Built frontend assets
COPY --from=frontend-build /build/dist ./frontend/dist

# Data volume
RUN mkdir -p /data

EXPOSE 8000

# Run from /app so the `app` package resolves, serving API + SPA
CMD ["sh", "-c", "cd /app/backend && uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
