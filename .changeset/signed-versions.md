---
"@project-gitgone/cli": minor
---

Signed versions: each version is signed by its author with a post-quantum ML-DSA-65 key, part of the `gg3` identity, and the signature is checked before a version is used. A version that was changed, or signed by another key than the one trusted for its author, is refused. Versions pushed before are accepted with a warning until a signed version is seen. Accounts migrated with a preview of the `gg3` keys must be reset by an administrator.
