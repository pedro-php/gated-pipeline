## `/hotfix` gate

One round, from the hotfix `SKILL.md`: the main agent runs lint/build/tests itself while **one**
Opus judge (`validator-depth`, `LENS: depth`, `MODE: hotfix`) runs concurrently; only blockers fail. `incident` →
majors/minors go to a follow-up `/fix`; `small` → majors are fixed in the same round. The convention
checks apply only where the diff touches them.
