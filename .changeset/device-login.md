---
"@project-gitgone/cli": minor
---

Passwordless login with a key per machine. Unlocking the vault registers the machine (an Ed25519 signing key and a post-quantum key holding a copy of your private key, both in the system keychain), then `gitgone login` signs in with it and commands unlock without a password. New `gitgone device list|rename|revoke|pair` and `gitgone login --pair <code>` add a machine from a trusted one after comparing a safety code. `gitgone logout` revokes the machine.
