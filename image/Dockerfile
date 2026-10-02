FROM pytorch/pytorch:2.8.0-cuda12.6-cudnn9-runtime
RUN pip install --no-cache-dir diffusers==0.35.1 transformers==4.57.1 accelerate==1.10.1 safetensors==0.6.2 pillow==11.3.0 starlette==1.7.0 uvicorn==0.53.0
WORKDIR /app
COPY server.py .
EXPOSE 8300
CMD ["python", "server.py"]
