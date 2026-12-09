# @project-gitgone/cli

## 26.13.1

### Patch Changes

- [`f6ba033`](https://github.com/project-gitgone/cli/commit/f6ba03322325da54163ce24125a5cd885a1c6167) Thanks [@Asuniia](https://github.com/Asuniia)! - `gitgone` alone now opens a full-screen interactive app: the state of the folder, what needs your attention, and every action of the CLI as lists, buttons and a `/` search, each with its equivalent command. Questions open as windows inside the app. Every command, `--json` and CI behaviour is unchanged; terminals smaller than 80x24 keep the short menu. Node.js 22 or newer is now required.

## 26.13.0

### Minor Changes

- [`3784c43`](https://github.com/project-gitgone/cli/commit/3784c43eaf30e0685591f6dd584fdec857f1561f) Thanks [@Asuniia](https://github.com/Asuniia)! - - `gitgone run` hides secret values in the output of the command when it is not a terminal (CI, AI agents); `--mask` and `--no-mask` force it.
  - New `gitgone export --format github|dotenv`, and a GitHub Action (`action.yml`) that loads the secrets of a CI token into a job, masked in the logs.

- [`98c97bc`](https://github.com/project-gitgone/cli/commit/98c97bc04eef85bc61a6713c1d3f791ad03d944c) Thanks [@Asuniia](https://github.com/Asuniia)! - New `gitgone project list|archive|unarchive|delete` and `gitgone env archive|unarchive|delete`. Only an archived project or environment can be deleted, after typing its name (or passing `--confirm <name>`). Archived environments are no longer offered when picking one.

- [`a46b24c`](https://github.com/project-gitgone/cli/commit/a46b24cad8286708c0d60e73c29803362f8dfa9c) Thanks [@Asuniia](https://github.com/Asuniia)! - Passwordless login with a key per machine. Unlocking the vault registers the machine (an Ed25519 signing key and a post-quantum key holding a copy of your private key, both in the system keychain), then `gitgone login` signs in with it and commands unlock without a password. New `gitgone device list|rename|revoke|pair` and `gitgone login --pair <code>` add a machine from a trusted one after comparing a safety code. `gitgone logout` revokes the machine.

- [`a46b24c`](https://github.com/project-gitgone/cli/commit/a46b24cad8286708c0d60e73c29803362f8dfa9c) Thanks [@Asuniia](https://github.com/Asuniia)! - New `gitgone export --format shell|json`: `export NAME='value'` lines to load the secrets with `eval`, or a JSON object of the variables.

- [`a46b24c`](https://github.com/project-gitgone/cli/commit/a46b24cad8286708c0d60e73c29803362f8dfa9c) Thanks [@Asuniia](https://github.com/Asuniia)! - Keys are now shared with the post-quantum hybrid KEM X-Wing (X25519 + ML-KEM-768) instead of RSA-4096, and each copy of a key is bound to its project and environment. The first unlock migrates the account: new key pair signed by the old RSA key, every held key and local stash re-encrypted, RSA copies replaced on the server. Teammates' CLIs trust the new key when the signature matches the RSA key they pinned.

- [`9f8bf7f`](https://github.com/project-gitgone/cli/commit/9f8bf7fc1b12d2b0a3c44578c8a6dcb7c48b104b) Thanks [@Asuniia](https://github.com/Asuniia)! - New `gitgone device protect` and `gitgone device unprotect`: the keys of this machine can be sealed with a FIDO2 security key (YubiKey, SoloKey, Titan...) through its hmac-secret extension, so they cannot be used without a touch of the key. Needs the FIDO2 tools of libfido2.

- [`a46b24c`](https://github.com/project-gitgone/cli/commit/a46b24cad8286708c0d60e73c29803362f8dfa9c) Thanks [@Asuniia](https://github.com/Asuniia)! - New `gitgone share create|open`: one-time links to share variables (or text from stdin) with someone without an account, encrypted with a key that stays in the link fragment, expiring after 1h to 7d. New `gitgone rotate`: lists the variables whose value has not changed since someone lost access, with who still knows them, then lets you enter or generate new values and pushes a new version.

- [`9f8bf7f`](https://github.com/project-gitgone/cli/commit/9f8bf7fc1b12d2b0a3c44578c8a6dcb7c48b104b) Thanks [@Asuniia](https://github.com/Asuniia)! - Signed versions: each version is signed by its author with a post-quantum ML-DSA-65 key, part of the `gg3` identity, and the signature is checked before a version is used. A version that was changed, or signed by another key than the one trusted for its author, is refused. Versions pushed before are accepted with a warning until a signed version is seen. Accounts migrated with a preview of the `gg3` keys must be reset by an administrator.

- [`1845de3`](https://github.com/project-gitgone/cli/commit/1845de3685a10e2b6eda1a263ab5871f2d5d3bd3) Thanks [@Asuniia](https://github.com/Asuniia)! - New `gitgone update` command: checks npm for a newer CLI and installs it with the package manager it was installed with (npm, pnpm, yarn or bun). `--check` only tells whether one exists.

### Patch Changes

- [`9f8bf7f`](https://github.com/project-gitgone/cli/commit/9f8bf7fc1b12d2b0a3c44578c8a6dcb7c48b104b) Thanks [@Asuniia](https://github.com/Asuniia)! - Fix the vault password being asked again although it was remembered: the keychain entry no longer depends on how the server URL is written (`--server`, `GITGONE_SERVER_URL`, the `.gitgone` file or the global configuration). A key remembered by an older version is moved to the new entry without asking the password.

## 26.12.1

### Patch Changes

- [`f48273c`](https://github.com/project-gitgone/cli/commit/f48273ce7121e36f5f987dfd47c5c5154249693d) Thanks [@Asuniia](https://github.com/Asuniia)! - A conflict now shows the value before, yours and the server's, with who pushed it and when. Values stay hidden until you choose "Show the values".

- [`f48273c`](https://github.com/project-gitgone/cli/commit/f48273ce7121e36f5f987dfd47c5c5154249693d) Thanks [@Asuniia](https://github.com/Asuniia)! - `push` and `rollback` work on projects that keep secrets in memory only: the server version is read in memory, nothing from it is written to `.env`, and `push` warns when it cannot merge what others pushed since your last sync.

## 26.12.0

### Minor Changes

- [`afb9d64`](https://github.com/project-gitgone/cli/commit/afb9d647766f26e20831a0b710b9d1bbba182aab) Thanks [@Asuniia](https://github.com/Asuniia)! - `push` checks that `.env` is valid before sending it, sends comment-only changes, and merges the versions pushed by others since your last sync instead of overwriting them; `pull` keeps your local changes. When the same variable changed on both sides, the CLI asks which version to keep. New `gitgone switch <env>` and `gitgone stash` (`pop`, `list`, `drop`). A project created from the web console gets its key on the first `push` or `pull`.

## 26.11.1

### Patch Changes

- [#5](https://github.com/project-gitgone/cli/pull/5) [`76ef57d`](https://github.com/project-gitgone/cli/commit/76ef57df2dde437b4c8b376567995150673def0d) Thanks [@Asuniia](https://github.com/Asuniia)! - New `gitgone log` command: the history of every environment of the project as a graph, like `git log --graph`, with the names of the keys added, changed or removed by each version (never their values), rollbacks and key rotations. Supports `-e`, `--limit` and `--json`. Requires a server with the timeline endpoint.

## 26.11.0

### Minor Changes

- [`2c2c368`](https://github.com/project-gitgone/cli/commit/2c2c36813f749c7d80ba755fdb177eb0b44769ff) Thanks [@Asuniia](https://github.com/Asuniia)! - `gitgone login` now handles every first connection: on a GitGone Cloud instance it signs in with the cloud account, on a new self-hosted server it creates the first administrator, otherwise it asks for the email and password. It replaces `gitgone admin setup`.

### Patch Changes

- [#4](https://github.com/project-gitgone/cli/pull/4) [`3f043b0`](https://github.com/project-gitgone/cli/commit/3f043b0835a782603578fca98aa4cbb7b906bff9) Thanks [@Asuniia](https://github.com/Asuniia)! - BREAKING: the CLI was redesigned and several commands were renamed (for example `keys` is now `key`, `passwd` is now `account password`, `admin users create` is now `user invite`). Typing an old name prints the new one. See the migration page of the documentation: https://docs.gitgone.org/docs/cli/migration.
  
  - `gitgone` alone opens a guided menu that signs you in, links the folder and offers the everyday actions.
  - The GitGone logo in color, then a grouped help with examples for every command and suggestions for mistyped commands.
  - Every command accepts `--json`, `--yes`, `--server` and `--no-color`, and never waits for an answer without a terminal.
  - `push` and `pull` show the variables that change (names only) and ask before applying.
  - New `status`, `whoami`, `logout`, `project info` and `team list` commands; `init` now also links existing projects and saves a default environment.
  - `pull` and `run` read the environment of a token when `GITGONE_TOKEN` is set, without login, linked folder or password, so pipelines can use the CLI. Only a verifier derived from the token is sent to the server.
  - Your vault is unlocked once, then remembered in the system keychain (macOS Keychain, Windows Credential Manager, Secret Service on Linux): no more password for every command. `gitgone logout` forgets it, `gitgone config set keychain off` turns it off. Without a keychain, the password is asked as before.
