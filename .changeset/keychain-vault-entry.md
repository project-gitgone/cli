---
"@project-gitgone/cli": patch
---

Fix the vault password being asked again although it was remembered: the keychain entry no longer depends on how the server URL is written (`--server`, `GITGONE_SERVER_URL`, the `.gitgone` file or the global configuration). A key remembered by an older version is moved to the new entry without asking the password.
