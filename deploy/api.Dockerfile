FROM python:3.11-slim-bookworm

ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PIP_NO_CACHE_DIR=1 PYTHONPATH=/opt/pickmate/apps/api
WORKDIR /opt/pickmate

COPY apps/api/requirements.txt ./requirements.txt
RUN pip install --no-compile -r requirements.txt \
    && groupadd --gid 10001 pickmate \
    && useradd --uid 10001 --gid 10001 --no-create-home pickmate \
    && install -d -o pickmate -g pickmate -m 0700 /state /backups

COPY apps/api/app ./apps/api/app
USER 10001:10001
EXPOSE 8011
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8011", "--proxy-headers", "--no-access-log"]
