---
name: kairos-update
description: "Kairos /update. Pull the latest Kairos Kit. Your data folder is not touched."
---

<!-- Built by scripts/agent-files.mjs from .claude/skills, .claude/commands and CLAUDE.md; edit those, not this one. -->

# /update: get the latest kit

The kit is code; the student's data folder (`KAIROS_HOME`, default `~/Kairos`)
is outside it and is never changed by an update. Arguments: `the text the user gave with this request (ask for it in one line when there is none)`

1. In the kit folder, run `git status --porcelain`. If files are modified, list
   them and ask whether to keep them aside (`git stash push -m "before update"`)
   or stop. Never discard them.
2. `git pull --ff-only`. If it cannot fast-forward, stop and say so; do not
   merge or rebase on the student's behalf.
3. `npm ci` (packages may have changed).
4. `npm test`. Report failures plainly; they do not affect the data.
5. Say what changed: `git log --oneline <old>..HEAD` (the old commit from step 2),
   in plain words, and whether a restart of the app is needed (it is when files under `apps/local/mcp/`, `.agents/` or `.gemini/` changed).
6. If the dashboard starts at login, restart it. On a Mac it is a service:
   `launchctl kickstart -k gui/$(id -u)/com.kairos-kit.dashboard`. On Windows
   it runs in a minimized window named "Kairos Kit dashboard": ask the student
   to close that window, then to open "Kairos Kit dashboard.cmd" in their
   Startup folder (Win+R, `shell:startup`), or to sign out and in.
7. If a stash was made in step 1, offer to restore it with `git stash pop`.
8. Call `setup_status`. If the update added settings that are not set yet,
   name the parts to re-run with `/setup --section <name>`.
