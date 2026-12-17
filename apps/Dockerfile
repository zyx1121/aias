# The store's fonts, served by each app under /aias-kit (apps have no network at run time).
FROM node:22-bookworm-slim AS fonts
WORKDIR /f
RUN npm pack --silent @fontsource-variable/noto-sans-tc@5.3.0 \
 && node -e "const c=require('crypto'),f=require('fs');const h='sha512-'+c.createHash('sha512').update(f.readFileSync('fontsource-variable-noto-sans-tc-5.3.0.tgz')).digest('base64');if(h!=='sha512-sniyvTx+yRXlce9bjBV0i3kBG3/YFJiz6SZA9plNJLCR4TbY8il+G759gAXWHZu01eAclbJEN2YR+qbQjZTjkg==')process.exit(1)" \
 && tar xzf fontsource-variable-noto-sans-tc-5.3.0.tgz && mkdir out && cp package/index.css out/noto-sans-tc.css && cp -r package/files out/files && cp package/LICENSE out/LICENSE-noto-sans-tc
COPY web/src/fonts/InterVariable.woff2 web/src/fonts/LICENSE.txt /f/out/

FROM python:3.12.13-slim-bookworm
# cuda (default): CUDA builds of torch and onnxruntime, about 4.5 GB compressed, for NVIDIA hosts.
# cpu: CPU builds, small enough for the MSI, for Intel hosts and as the offline fallback.
ARG VARIANT=cuda
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY apps/requirements/ /tmp/requirements/
RUN case "$VARIANT" in cuda) lock=runtime-linux.txt ;; cpu) lock=runtime-linux-cpu.txt ;; *) exit 1 ;; esac \
 && cp "/tmp/requirements/$lock" /app/requirements.txt && rm -r /tmp/requirements
RUN pip install --no-cache-dir --require-hashes --only-binary=:all: -r /app/requirements.txt
COPY apps/workers/ /app/
COPY --from=fonts /f/out/ /app/kit-fonts/
COPY apps/NOTICE.md /app/NOTICE.md
COPY apps/licenses/ /app/licenses/
RUN mkdir /data && chown 1000:1000 /data
USER 1000:1000
# CUDA 12 and cuDNN 9 come with the CUDA build of torch. onnxruntime-gpu, in the image or in an
# original Space's environment, finds them here. The CUDA image also runs on CPU; the CPU image has no such paths.
ENV LD_LIBRARY_PATH=/usr/local/lib/python3.12/site-packages/nvidia/cublas/lib:/usr/local/lib/python3.12/site-packages/nvidia/cuda_cupti/lib:/usr/local/lib/python3.12/site-packages/nvidia/cuda_nvrtc/lib:/usr/local/lib/python3.12/site-packages/nvidia/cuda_runtime/lib:/usr/local/lib/python3.12/site-packages/nvidia/cudnn/lib:/usr/local/lib/python3.12/site-packages/nvidia/cufft/lib:/usr/local/lib/python3.12/site-packages/nvidia/curand/lib:/usr/local/lib/python3.12/site-packages/nvidia/cusolver/lib:/usr/local/lib/python3.12/site-packages/nvidia/cusparse/lib:/usr/local/lib/python3.12/site-packages/nvidia/nvjitlink/lib
ENV AIAS_IMAGE_VARIANT=$VARIANT
ENV HOME=/data PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 HF_HUB_DISABLE_TELEMETRY=1 GRADIO_ANALYTICS_ENABLED=False OMP_NUM_THREADS=4
EXPOSE 7860
ENTRYPOINT ["python", "/app/runtime.py"]
