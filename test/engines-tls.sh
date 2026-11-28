#!/usr/bin/env bash
# Gives the running test engines TLS, with throwaway certificates made inside the containers: none is in the
# repository, and the keys of the certificate authorities are deleted. Works on the containers of compose.yaml
# and on CI's service containers, which are found by their ports. Safe to run again.
set -euo pipefail

dir=/etc/agentable-tls

container() {
  local found
  found=$(docker ps -q --filter "publish=$1")
  [ -n "$found" ] || { echo "No test engine on port $1: start them first." >&2; exit 1; }
  echo "$found"
}
mysql=$(container 43306)
mariadb=$(container 43307)
postgresql=$(container 45432)

# PostgreSQL's image has openssl. The certificates are made once and then copied from there.
docker exec -i -u root "$postgresql" bash -euo pipefail <<SH
mkdir -p $dir && cd $dir
[ -f done ] && exit 0
authority() {
  openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=\$2" -keyout \$1.key -out \$1.crt 2>/dev/null
}
issue() {
  openssl req -newkey rsa:2048 -nodes -subj "/CN=\$2" -keyout \$1.key -out \$1.csr 2>/dev/null
  openssl x509 -req -in \$1.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 3650 -out \$1.crt \
    -extfile <(echo "\$3") 2>/dev/null
}
authority ca 'Agentable test CA'
authority other-ca 'Agentable other test CA'
# For 127.0.0.1 only, so that 'localhost' is a wrong host name for it.
issue server agentable-test-engine 'subjectAltName=IP:127.0.0.1'
issue client agentable_cert 'extendedKeyUsage=clientAuth'
rm ca.key other-ca.key ./*.csr ./*.srl
touch done
SH

for engine in "$mysql" "$mariadb"; do
  for file in ca.crt server.crt server.key; do
    docker exec "$postgresql" cat "$dir/$file" |
      docker exec -i -u root "$engine" sh -c "mkdir -p $dir && cat > $dir/$file"
  done
  docker exec -u root "$engine" sh -c "chown -R mysql $dir && chmod 644 $dir/*.crt && chmod 600 $dir/server.key"
done

# Users who may sign in only with a client certificate.
cert_user="CREATE USER IF NOT EXISTS agentable_cert IDENTIFIED BY 'agentable' REQUIRE X509;"

docker exec "$mysql" mysql -h 127.0.0.1 -pagentable -e "
  SET GLOBAL ssl_ca = '$dir/ca.crt';
  SET GLOBAL ssl_cert = '$dir/server.crt';
  SET GLOBAL ssl_key = '$dir/server.key';
  ALTER INSTANCE RELOAD TLS;
  $cert_user"

# MariaDB reads where its certificate is only when it starts. Its data is thrown away with that, once.
mariadb_ready() {
  for _ in $(seq 60); do
    docker exec "$mariadb" healthcheck.sh --connect --innodb_initialized >/dev/null 2>&1 && return
    sleep 1
  done
  echo 'MariaDB did not come back.' >&2
  exit 1
}
if [ "$(docker exec "$mariadb" mariadb -h 127.0.0.1 -pagentable -N -e 'SELECT @@ssl_cert')" != "$dir/server.crt" ]; then
  # A world-writable config file is ignored.
  printf '[mariadbd]\nssl_ca=%s\nssl_cert=%s\nssl_key=%s\n' $dir/ca.crt $dir/server.crt $dir/server.key |
    docker exec -i -u root "$mariadb" sh -c 'f=/etc/mysql/conf.d/agentable-tls.cnf && cat > $f && chmod 644 $f'
  docker restart "$mariadb" >/dev/null
  mariadb_ready
fi
docker exec "$mariadb" mariadb -h 127.0.0.1 -pagentable -e "
  FLUSH SSL;
  $cert_user"

docker exec -u root "$postgresql" sh -c "chown -R postgres $dir && chmod 600 $dir/server.key"
# The certificate rule goes first: the first line that matches decides.
docker exec -u postgres "$postgresql" sh -c '
  grep -q agentable_cert "$PGDATA/pg_hba.conf" ||
    sed -i "1i hostssl all agentable_cert all cert" "$PGDATA/pg_hba.conf"'
docker exec -i "$postgresql" psql -U postgres -v ON_ERROR_STOP=1 -q <<SQL
SELECT 'CREATE ROLE agentable_cert LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'agentable_cert') \gexec
ALTER SYSTEM SET ssl_ca_file = '$dir/ca.crt';
ALTER SYSTEM SET ssl_cert_file = '$dir/server.crt';
ALTER SYSTEM SET ssl_key_file = '$dir/server.key';
ALTER SYSTEM SET ssl = on;
SELECT pg_reload_conf() \g /dev/null
SQL
echo 'The test engines serve TLS.'
