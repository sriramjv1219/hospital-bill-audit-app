# Trial-only PaddleOCR reader image (Code Generation Q2 A; NFR Requirements R-11). Used only by
# scripts/reader-trial.ts on synthetic bills, never for real bills and never published.
# The top-level wheels and the model archives are checked against the SHA-256s recorded in
# reader/reader-image.lock.json; their transitive Python dependencies are resolved by pip and are
# not hash-pinned (recorded in the lock file as a known gap of the trial image).
# Build from the repository root:   docker build -f reader/trial/paddle/Dockerfile -t hbc-reader-paddle .
# Run with --network none like the everyday image.
FROM docker.io/library/python:3.12.14-slim-bookworm@sha256:392307d22300de8b5986851a12d9176dfc0fc073e65bf6523ebd7dcbeb23564e
ENV PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1 PADDLE_MODEL_DIR=/opt/models PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK=True
RUN apt-get update && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 libgomp1 && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /wheels /opt/models && cd /wheels \
 && pip download --no-deps paddleocr==3.7.0 paddlex==3.7.2 paddlepaddle==3.3.1 --only-binary=:all: --platform manylinux1_x86_64 --python-version 3.12 -d /wheels \
 && printf '%s\n' \
   "c0f0a81ad4112727f30c6fcf986ac0ef6a120d31ee0991a01fae0357ee32d338  paddleocr-3.7.0-py3-none-any.whl" \
   "f1678bf650bbaccfd8f0d4e49d0ae631b4685c829fdae6e802ccd90d4fcb9a7f  paddlex-3.7.2-py3-none-any.whl" \
   "9016fc497213e1101261684321fbb31ef5960019ef39cb07ded27bc70e2a9858  paddlepaddle-3.3.1-cp312-cp312-manylinux1_x86_64.whl" \
   | sha256sum -c - \
 && pip install /wheels/paddlepaddle-3.3.1-cp312-cp312-manylinux1_x86_64.whl /wheels/paddlex-3.7.2-py3-none-any.whl "paddlex[ocr-core]==3.7.2" /wheels/paddleocr-3.7.0-py3-none-any.whl \
 && rm -rf /wheels
RUN cd /opt/models && python -c "import urllib.request as u; base='https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0/'; [u.urlretrieve(base+n+'_infer.tar', n+'.tar') for n in ('PP-OCRv5_mobile_det','en_PP-OCRv5_mobile_rec','SLANet_plus')]" \
 && printf '%s\n' \
   "50446e5d01ac2a73d5319c89513281f6578414c888c602f9af13f93feefffc58  PP-OCRv5_mobile_det.tar" \
   "e595b4cf2ffad19fbb5a61ba345d63939577a3ab8717b6e5995642590c9101b4  en_PP-OCRv5_mobile_rec.tar" \
   "68526c5c6573a8a17cdc14805e026f11c2545e42d89a1317bb58d3e1e4b58318  SLANet_plus.tar" \
   | sha256sum -c - \
 && for f in *.tar; do tar -xf "$f" && rm "$f"; done
COPY reader/trial/paddle/reader.py /app/reader.py
RUN chmod -R a-w /app /opt/models && useradd --create-home --uid 10001 reader
USER reader
ENTRYPOINT ["python", "/app/reader.py"]
