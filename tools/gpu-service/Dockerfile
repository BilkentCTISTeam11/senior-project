# Local GPU inference service (prototype, staging only): the fal queue contract of `fal-ai/sam-3/3d-objects` served from
# the founder's RTX 4070 Ti, plus a SAM 2.1 box->mask job (the mask step m9_match `enhance` runs on the Mac today).
#
#   docker build -t renoda-staging/gpu-service:0.1 tools/gpu-service
#
# Weights are NOT in the image: they live in the cache volume /models (host /srv/agentic-os/data/gpu-models/hf), fetched
# once at a pinned revision (command in compose.staging.yml); the service itself runs with HF_HUB_OFFLINE=1.
# Licences: PyTorch BSD-3, SAM 2 code + weights Apache-2.0, FastAPI/uvicorn MIT/BSD. Meta SAM 3D Objects (SAM License,
# gated, >=32 GB VRAM) is loaded only when its checkpoint directory is mounted; it is not bundled.
FROM pytorch/pytorch:2.5.1-cuda12.1-cudnn9-runtime

ENV PIP_NO_CACHE_DIR=1 PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    HF_HOME=/models/hf HF_HUB_OFFLINE=1 TORCH_HOME=/models/torch SAM2_BUILD_CUDA=0

RUN pip install fastapi==0.115.6 uvicorn==0.34.0 pillow==11.0.0 numpy==1.26.4 hydra-core==1.3.2 iopath==0.1.10 \
      huggingface_hub==0.27.1 tqdm==4.67.1 \
 && pip install --no-deps "https://github.com/facebookresearch/sam2/archive/2b90b9f5ceec907a1c18123530e92e794ad901a4.zip" \
 && python -c "import sam2, fastapi; print('ok')"

RUN useradd -u 1000 -m gpusvc
COPY --chown=root:root service /opt/gpu-service/service
WORKDIR /opt/gpu-service
USER gpusvc
EXPOSE 8000
CMD ["uvicorn", "service.app:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
