#!/bin/sh
# Keeps Prometheus on 127.0.0.1:9410 and Grafana on 127.0.0.1:3411 reachable.
# kubectl port-forward stops when its pod is replaced (every redeploy), so each one is
# restarted in a loop. Stop with Ctrl-C, or `kill <pid of this script>`: it stops its own
# loops and the kubectl processes it started, and nothing else.
forward() {
  trap 'kill "$child" 2>/dev/null; exit 0' INT TERM
  while true; do
    kubectl -n monitoring port-forward "svc/$1" "$2:$3" >/dev/null 2>&1 &
    child=$!
    wait "$child"
    sleep 2
  done
}
forward prometheus 9410 9090 &
p1=$!
forward grafana 3411 3000 &
p2=$!
trap 'kill "$p1" "$p2" 2>/dev/null; wait; exit 0' INT TERM
wait
