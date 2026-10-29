#!/bin/sh
# Owner-run launcher; the owner prepares the private state directory at deploy.
set -eu
umask 077

if tmux has-session -t '=renoda-team-access' 2>/dev/null; then
    printf 'running\n'
elif [ ! -d /home/ulas/.renoda-team-access ] || [ ! -f /home/ulas/.renoda-team-access/share_private_readonly.py ]; then
    printf '{"errors":1,"code":8}\n'
    exit 8
elif tmux new-session -d -s renoda-team-access 'exec python3 /home/ulas/.renoda-team-access/share_private_readonly.py --root /home/ulas/renoda-veri --group renoda-team --watch >> /home/ulas/.renoda-team-access/watch.log 2>&1' 2>/dev/null; then
    sleep 1
    if tmux has-session -t '=renoda-team-access' 2>/dev/null; then
        printf 'started\n'
    else
        printf '{"errors":1,"code":8}\n'
        exit 8
    fi
elif tmux has-session -t '=renoda-team-access' 2>/dev/null; then
    # Another launcher won the session creation race.
    printf 'running\n'
else
    printf '{"errors":1,"code":8}\n'
    exit 8
fi
