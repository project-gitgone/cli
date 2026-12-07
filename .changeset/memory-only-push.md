---
"@project-gitgone/cli": patch
---

`push` and `rollback` work on projects that keep secrets in memory only: the server version is read in memory, nothing from it is written to `.env`, and `push` warns when it cannot merge what others pushed since your last sync.
