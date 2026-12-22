# Renoda STAGING: Stable Fast 3D preview service (RS-05, PR-4). Not deployed to production.
#
#   docker build -t renoda-staging/gpu-sf3d:<tag> apps/gpu-sf3d
#
# Same model code and Python pins as the Company OS room-scan bench (image roomscan-bench:0.3, docs/ROOMSCAN_BENCH.md), so the bench's
# numbers (3.7 cm with the gravity correction, ~0.24 s, ~6.3 GB peak VRAM) carry over.
# NOT in the image: the weights (gated; fetched once into a mounted cache by `python -m sf3d_service.fetch_weights` with HF_TOKEN) and
# any token or key (SF3D_SERVICE_KEY comes from the environment at run time).
# Licences: SF3D code + weights Stability AI Community License (free under USD 1M annual revenue, registration required; see NOTICE);
# PyTorch BSD-3; trimesh, rembg, onnxruntime, open_clip MIT; einops, jaxtyping, omegaconf, transformers, huggingface_hub Apache/MIT.
FROM pytorch/pytorch:2.5.1-cuda12.1-cudnn9-runtime

ENV PIP_NO_CACHE_DIR=1 PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HF_HOME=/models/hf HF_HUB_OFFLINE=1 HF_HUB_DISABLE_TELEMETRY=1 \
    PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True

RUN apt-get update && apt-get install -y --no-install-recommends build-essential unzip && rm -rf /var/lib/apt/lists/*
# The bench image's resolved versions (pip freeze of roomscan-bench:0.3), so the bench numbers carry over.
RUN pip install "numpy==2.2.6" "pillow==11.0.0" "huggingface_hub==0.36.2" "safetensors==0.6.2" "transformers==4.56.2" \
      "tokenizers==0.22.1" "einops==0.7.0" "jaxtyping==0.2.31" "omegaconf==2.3.0" "open_clip_torch==2.24.0" "timm==1.0.31" \
      "ftfy==6.3.1" "trimesh==4.4.1" "pynanoinstantmeshes==0.0.3" "gpytoolbox==0.2.0" "rembg==2.0.57" "onnxruntime==1.20.1"
# SF3D at the bench's commit. Its texture baker / UV unwrapper are imported by the model module, so they are built (CPU only: this
# service exports geometry only and never bakes textures).
ADD https://github.com/Stability-AI/stable-fast-3d/archive/ff21fc491b4dc5314bf6734c7c0dabd86b5f5bb2.zip /tmp/sf3d.zip
RUN cd /opt && unzip -q /tmp/sf3d.zip && mv stable-fast-3d-ff21fc491b4dc5314bf6734c7c0dabd86b5f5bb2 sf3d && rm /tmp/sf3d.zip && \
    cd /opt/sf3d && USE_CUDA=0 pip install --no-build-isolation ./texture_baker ./uv_unwrapper && chmod -R a+rX /opt/sf3d
ENV PYTHONPATH=/opt/sf3d:/opt/gpu-sf3d

RUN useradd -u 10003 -m sf3d
COPY --chown=root:root sf3d_service /opt/gpu-sf3d/sf3d_service
COPY --chown=root:root NOTICE /opt/gpu-sf3d/NOTICE
# Fails the build if SF3D, its compiled extensions or the service cannot be imported (no GPU or weights needed for this).
RUN python -c "import sf3d.system, texture_baker, uv_unwrapper, open_clip, sf3d_service.core, sf3d_service.server, sf3d_service.backend; print('ok')"
WORKDIR /opt/gpu-sf3d
USER sf3d
EXPOSE 8000
CMD ["python", "-m", "sf3d_service.server"]
