---
"@project-gitgone/cli": minor
---

`push` checks that `.env` is valid before sending it, sends comment-only changes, and merges the versions pushed by others since your last sync instead of overwriting them; `pull` keeps your local changes. When the same variable changed on both sides, the CLI asks which version to keep. New `gitgone switch <env>` and `gitgone stash` (`pop`, `list`, `drop`). A project created from the web console gets its key on the first `push` or `pull`.
