---
"@project-gitgone/cli": minor
---

- `gitgone run` hides secret values in the output of the command when it is not a terminal (CI, AI agents); `--mask` and `--no-mask` force it.
- New `gitgone export --format github|dotenv`, and a GitHub Action (`action.yml`) that loads the secrets of a CI token into a job, masked in the logs.
