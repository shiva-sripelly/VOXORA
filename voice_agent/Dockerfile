FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /srv
COPY requirements.lock .
RUN pip install --no-cache-dir -r requirements.lock
COPY agent.py .
RUN useradd -m worker && chown -R worker /srv
USER worker
RUN python agent.py download-files
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=20s --timeout=5s --start-period=20s --retries=5 \
  CMD python -c "import os, urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"VOICE_HEALTH_PORT\", \"8081\")}/', timeout=3)"
CMD ["python", "agent.py", "start"]
