#!/usr/bin/env bash
# Prepares the running SSH test server: TCP forwarding, and throwaway client keys made inside the container
# (none is in the repository). Works on the container of compose.yaml and on CI's service container, which is
# found by its port. Safe to run again, also while tests use it.
set -euo pipefail

ssh=$(docker ps -q --filter publish=42222)
[ -n "$ssh" ] || { echo 'No SSH test server on port 42222: start the test engines first.' >&2; exit 1; }

docker exec -i -u root "$ssh" sh -eu <<'SH'
dir=/etc/agentable-ssh
[ -f $dir/done ] && exit 0
mkdir -p $dir
# The image writes its configuration when it first starts.
config=/config/sshd/sshd_config
for _ in $(seq 60); do
  [ -f /config/sshd.pid ] && break
  sleep 1
done
ssh-keygen -q -t ed25519 -N '' -f $dir/plain
ssh-keygen -q -t ed25519 -N 'agentable passphrase' -f $dir/protected
cat $dir/plain.pub $dir/protected.pub >> /config/.ssh/authorized_keys
sed -i 's/^AllowTcpForwarding no/AllowTcpForwarding yes/' $config
# The tests fail to sign in on purpose, many at a time: sshd must not shut them out for it.
sed -i '1i PerSourcePenalties no\nMaxStartups 100' $config
kill -HUP "$(cat /config/sshd.pid)"
touch $dir/done
SH
for _ in $(seq 30); do
  docker exec "$ssh" nc -z 127.0.0.1 2222 && break
  sleep 1
done
echo 'The SSH test server is ready.'
