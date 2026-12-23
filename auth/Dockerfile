FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.14 /uv /usr/local/bin/uv

WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --no-dev --frozen
ENV PATH="/app/.venv/bin:$PATH"

COPY app ./app

EXPOSE 8000
# nginx logs the requests; a second log here would keep the tokens of password links.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
