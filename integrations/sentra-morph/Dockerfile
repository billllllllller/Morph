FROM python:3.12-slim

WORKDIR /app
COPY pyproject.toml README.md ./
COPY src ./src
RUN python -m pip install --no-cache-dir .

EXPOSE 8790
CMD ["sentra-morph-bridge", "serve", "--host", "0.0.0.0", "--port", "8790"]

