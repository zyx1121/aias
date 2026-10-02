FROM python:3.12.13-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY apps/requirements/runtime-linux.txt /app/requirements.txt
RUN pip install --no-cache-dir --require-hashes --only-binary=:all: -r /app/requirements.txt
COPY apps/workers/ /app/
COPY apps/NOTICE.md /app/NOTICE.md
COPY apps/licenses/ /app/licenses/
RUN mkdir /data && chown 1000:1000 /data
USER 1000:1000
ENV HOME=/data PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 HF_HUB_DISABLE_TELEMETRY=1 GRADIO_ANALYTICS_ENABLED=False OMP_NUM_THREADS=4
EXPOSE 7860
ENTRYPOINT ["python", "/app/runtime.py"]
