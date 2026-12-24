# The same PostgreSQL version as the database, so its dump and restore tools match.
FROM postgres:16-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends gnupg tzdata && rm -rf /var/lib/apt/lists/*
# The portal runs as user 1000 and owns the files folder.
RUN mkdir -p /data/storage && chown 1000:1000 /data/storage && chmod 700 /data/storage
COPY *.sh /opt/backup/
ENTRYPOINT []
CMD ["bash", "/opt/backup/schedule.sh"]
