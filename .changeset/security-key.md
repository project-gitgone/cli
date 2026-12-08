---
"@project-gitgone/cli": minor
---

New `gitgone device protect` and `gitgone device unprotect`: the keys of this machine can be sealed with a FIDO2 security key (YubiKey, SoloKey, Titan...) through its hmac-secret extension, so they cannot be used without a touch of the key. Needs the FIDO2 tools of libfido2.
