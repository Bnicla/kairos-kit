---
name: kairos-debrief
description: "Kairos /debrief. Interview Coach: After an interview, from your own account of it: notes, feedback, and what to add to your knowledge base."
---

<!-- Built by scripts/agent-files.mjs from .claude/skills, .claude/commands and CLAUDE.md; edit those, not this one. -->

# /debrief: after an interview

Follow the `kairos` skill, Workflow I (interview debrief). Input: `the text the user gave with this request (ask for it in one line when there is none)`

This is the Interview Coach's work.

Kairos takes text only. It records nothing, listens to nothing and joins no
meeting.

1. Find the application: `list_applications`, match on company, link or id. If
   several match, ask which one.
2. If the user has not given their account of the interview yet, ask for it in
   one message. It can be what they remember, typed or dictated; their notes;
   or a transcript. Say once, in these words or close to them: "If you paste a
   transcript, it has to be one that everyone in the conversation agreed to.
   That is yours to make sure of. Kairos does not record and does not join the
   call." Do not ask for proof, and do not refuse an account.
3. `get_debrief_evidence({ appId })`, and follow its `system_prompt` exactly.
   Check that `evidence_for` names this application. If it says that no
   preparation is on file and the user has a brief or notes made before the
   interview somewhere else, ask them to paste it (they may name the file instead).
4. Ask once, in one message, for what the account lacks and the notes need:
   the date, which round it was, who was met and their role, the next step.
   What the user does not know stays empty.
5. `save_debrief({ appId, debrief })`. It writes the call notes and the
   feedback into the application's folder and returns the steps below.
6. Show, in this order: the notes in a few lines (who was met, what they
   asked, what they said about the role, the team and the process, the next
   step); the feedback in plain sentences, with no score and no grade; each
   number the save returned, in one plain sentence. Name the two files.
7. Record the interview on the board: `set_application_status` with the
   arguments the save returned (the status, the round and the note). If the
   user stated an outcome, use that status. Never edit the application's
   files by hand for this.
8. List the questions with the answer given, and ask which answers the user
   would give again. Save each one they choose with
   `save_qa({ appId, question, answer, topics, kind: "interview" })`. An
   answer they want to improve first is reworded with them, from facts of the
   knowledge base, then saved.
9. Ask about each thing the user said that the knowledge base does not hold,
   one at a time: is it true as said, and should it be added? Only on their
   yes, `save_confirmed_fact` in their words (a story: `save_star_story`). A
   number of theirs with no entry in the metrics register is settled first
   (what was counted, the baseline, how it was measured, over which period),
   then `save_metric`. If they say it was not exact, save nothing.
10. Close in two lines: what was saved and where, and what to prepare for the
    next round. When a next round is planned, offer `/prep`.

Never put in the notes something the account does not hold. Never coach the
user to claim something the knowledge base does not hold.
