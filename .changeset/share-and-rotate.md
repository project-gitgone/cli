---
"@project-gitgone/cli": minor
---

New `gitgone share create|open`: one-time links to share variables (or text from stdin) with someone without an account, encrypted with a key that stays in the link fragment, expiring after 1h to 7d. New `gitgone rotate`: lists the variables whose value has not changed since someone lost access, with who still knows them, then lets you enter or generate new values and pushes a new version.
