---
"@project-gitgone/cli": minor
---

Keys are now shared with the post-quantum hybrid KEM X-Wing (X25519 + ML-KEM-768) instead of RSA-4096, and each copy of a key is bound to its project and environment. The first unlock migrates the account: new key pair signed by the old RSA key, every held key and local stash re-encrypted, RSA copies replaced on the server. Teammates' CLIs trust the new key when the signature matches the RSA key they pinned.
