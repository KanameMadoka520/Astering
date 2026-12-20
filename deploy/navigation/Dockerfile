FROM python:3.12.16-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64
ENV PYTHONDONTWRITEBYTECODE=1 OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=2 TOKENIZERS_PARALLELISM=false
WORKDIR /worker
COPY requirements.lock models.py ./
RUN python -m pip install --no-deps --only-binary=:all: --disable-pip-version-check --require-hashes --no-compile --no-cache-dir -r requirements.lock
RUN python models.py
COPY alternate.py ./
ARG WITH_ALTERNATE=1
RUN if [ "$WITH_ALTERNATE" = 1 ]; then python alternate.py; fi
COPY commands.txt vocabulary.py ./
RUN python vocabulary.py
COPY worker.py semantic.py anchors.json ./
ENV MALLOC_ARENA_MAX=2
ARG SOURCE_COMMIT
LABEL org.opencontainers.image.title="Astering Navigation" \
      org.opencontainers.image.version="4" \
      org.opencontainers.image.revision="$SOURCE_COMMIT" \
      org.opencontainers.image.source="https://github.com/KanameMadoka520/Astering"
USER 1000:1000
ENTRYPOINT ["python", "-u", "worker.py"]
