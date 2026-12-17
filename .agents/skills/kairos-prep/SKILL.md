---
name: kairos-prep
description: "Kairos /prep. Interview Coach: Interview prep for one application, built from your knowledge base."
---

<!-- Built by scripts/agent-files.mjs from .claude/skills, .claude/commands and CLAUDE.md; edit those, not this one. -->

# /prep: interview preparation

Follow the `kairos` skill, Workflow H (interview prep). Input: `the text the user gave with this request (ask for it in one line when there is none)`

This is the Interview Coach's work.

1. Find the application: `list_applications`, match on company, link or id. If
   several match, ask which one. `read_application({ appId })` for the score and
   the ad. When it returns `interview_notes`, an earlier interview was held for
   this application: start from what was asked, what they said about the next
   round, and what the feedback said to prepare.
2. Ask once about the interview: the round (screen, hiring manager, panel), the
   format, and who they meet. Do not look people up beyond what the student
   shares.
3. Search for the company's recent news (one or two searches, last six months).
4. Write the Interview Coach's brief, short and in this order: the company in 60 seconds; the
   three strongest stories from the knowledge base mapped to the ad's own words, each
   with its real numbers; the biggest gap and the truthful way to address it;
   what the interviewers are really testing; three questions to ask them.
5. Stories: use `knowledge-base/star-stories.json` when it has them; build the
   missing ones from the knowledge base with the student, then `save_star_story`
   (source = the experience file, numbers from the metrics register).
6. Save the brief with the application: `save_prep_brief({ appId, brief })`.
   The debrief after the interview says which prepared points were used.
7. Offer practice: likely questions one at a time, feedback grounded in the
   knowledge base. Save answers the student likes with `save_qa`.
8. If the application is not yet in the interviewing column,
   `set_application_status({ appId, status: "interviewing", interview_round })`.
9. Say once that `/debrief` takes their account of the interview afterwards.

Never coach the student to claim something the knowledge base does not hold.
