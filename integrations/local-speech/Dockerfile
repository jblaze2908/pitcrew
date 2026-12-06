FROM python:3.12-slim
RUN pip install --no-cache-dir faster-whisper==1.2.1 av==16.0.1
RUN python -c "from faster_whisper import WhisperModel; WhisperModel('base', device='cpu', compute_type='int8', download_root='/models')"
WORKDIR /app
COPY server.py .
# Resolve the cached revision at build time so runtime needs neither network nor a writable model cache.
USER root
RUN python -c "from pathlib import Path; import os; os.symlink(str(next(Path('/models/models--Systran--faster-whisper-base/snapshots').iterdir())), '/models/base')"
USER 1500:1500
ENV SPEECH_MODEL=/models/base HF_HUB_OFFLINE=1
HEALTHCHECK --interval=30s --timeout=5s CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:8090/healthz')"
CMD ["python", "server.py"]
