#!/bin/sh
set -eu
install -d -o postgres -g postgres -m 0700 /var/lib/postgresql/pikit-tls
install -o postgres -g postgres -m 0600 /tls/team-db.key /var/lib/postgresql/pikit-tls/server.key
install -o postgres -g postgres -m 0644 /tls/team-db.pem /var/lib/postgresql/pikit-tls/server.crt
install -o postgres -g postgres -m 0600 /fixtures/pg_hba.conf /var/lib/postgresql/pikit-tls/pg_hba.conf
exec docker-entrypoint.sh postgres -c ssl=on \
  -c ssl_cert_file=/var/lib/postgresql/pikit-tls/server.crt \
  -c ssl_key_file=/var/lib/postgresql/pikit-tls/server.key \
  -c hba_file=/var/lib/postgresql/pikit-tls/pg_hba.conf
