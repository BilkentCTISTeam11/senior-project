# Renoda STAGING: the product-mask service (OC-30 step 6, SAM 2.1). Not deployed to production.
#
#   docker build -t renoda-staging/gpu-perception:<tag> apps/gpu-perception
#
# NOT in the image: the weights (fetched once into a mounted directory by `python -m perception_service.fetch_weights`, sha256 checked)
# and the key (PERCEPTION_SERVICE_KEY comes from the environment). Licences: see NOTICE (SAM 2.1 code and weights Apache-2.0).
FROM pytorch/pytorch:2.5.1-cuda12.1-cudnn9-runtime

ENV PIP_NO_CACHE_DIR=1 PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True

RUN pip install "numpy==1.26.4" "pillow==12.3.0" "opencv-python-headless==4.11.0.86" "hydra-core==1.3.8" "iopath==0.1.10" "tqdm==4.70.1"
# The code at the commit the offline gate ran, without its optional CUDA extension; sam2 is imported from this directory.
ADD --checksum=sha256:fe93082a71a885a427894b1eab76341768781b6b58a298a0717e03862097d137 https://github.com/facebookresearch/sam2/archive/2b90b9f5ceec907a1c18123530e92e794ad901a4.zip /tmp/sam2.zip
RUN cd /opt && python -m zipfile -e /tmp/sam2.zip /opt && mv sam2-2b90b9f5ceec907a1c18123530e92e794ad901a4 sam2 && rm /tmp/sam2.zip && rm -rf sam2/demo && chmod -R a+rX /opt/sam2
ENV PYTHONPATH=/opt/sam2:/opt/gpu-perception

RUN useradd -u 10004 -m perception
COPY --chown=root:root perception_service /opt/gpu-perception/perception_service
COPY --chown=root:root NOTICE /opt/gpu-perception/NOTICE
# Fails the build if anything the service imports is missing (no GPU or weights needed).
RUN python -c "import cv2, sam2.build_sam, sam2.sam2_image_predictor, perception_service.server, perception_service.backend; print('ok')"
WORKDIR /opt/gpu-perception
USER perception
EXPOSE 8000
CMD ["python", "-m", "perception_service.server"]
