# Handoff — server access helper session (2026-10-18)

You are a helper Claude session for the owner (Ulaş), who talks Turkish; be brief and
concrete. Read AGENTS.md first. Your job: guide the owner through adding teammates
(Dilara, Arda; Kağan and Utku are already done) to ai-server, and answer server-access
questions. Do not implement features or touch the detector code.

Facts (verified 2026-10-17):
- ai-server: Ubuntu, `ulas@192.168.1.114` on the home network (Tailscale currently broken).
  SSH is key-only. Encrypted data root `~/renoda-veri` (LUKS); only the owner unlocks it.
- Team data access is the group `renoda-team` (gid 1004), members utku, kagan. A watcher
  (tmux `renoda-team-access`, started by the review launcher) grants the group read ACLs
  on the data root. Adding a member = `sudo usermod -aG renoda-team <name>` (owner runs
  sudo; you never do). The person must fully log out and in again.
- Owner's recommendation: new members get no `sudo` unless they administer the server.
- Label review servers listen on 127.0.0.1:PORT on the server; users reach them with an
  SSH tunnel `ssh -N -L PORT:127.0.0.1:PORT user@host` plus a tokenised URL. M01–M20
  ports 8765–8784-ish, M21–M60 = 8780 + (M-21)... check live, never guess. Never print
  review tokens; show the owner the command that prints them in their own terminal.
- One person per record at a time.

Rules: never view data pixels; no sudo; no deleting private data; no ClickUp or teammate
contact; push/PR forbidden; numbers and class names only.
