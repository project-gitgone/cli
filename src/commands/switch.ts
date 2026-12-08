import { defineGitgoneCommand } from '@/cli/command.js';
import { UsageError } from '@/cli/errors.js';
import { getLocalConfig, setLocalConfig } from '@/lib/config.js';
import { fetchEnvironments } from '@/services/environments.js';
import { fetchEnvironmentKey } from '@/services/keyring.js';
import { decryptLatest, fetchLatest } from '@/services/snapshots.js';
import { folderStashes, saveStash } from '@/services/stash.js';
import { markSynced } from '@/services/sync.js';
import { ask } from '@/ui/ask.js';
import { emptyEnvFile, envFileExists, readEnvFile, writeEnvFile } from '@/ui/env-file.js';
import { info, success, warn } from '@/ui/messages.js';
import { DEFAULT_ENVIRONMENT, linkedProject, unlockVault } from '@/commands/shared.js';
import { hasLocalChanges, startingPoint } from '@/commands/stash.js';

export const switchCommand = defineGitgoneCommand({
  meta: {
    name: 'switch',
    description: 'Work on another environment: its secrets replace the local .env',
    group: 'Secrets',
    examples: ['gitgone switch staging', 'gitgone switch -c preview'],
  },
  args: {
    name: { type: 'positional', required: true, description: 'Environment name' },
    create: { type: 'boolean', alias: 'c', description: 'Start a new environment from the current .env' },
  },
  run: async ({ args, ctx }) => {
    const { projectId } = linkedProject();
    const name = args.name;
    const current = getLocalConfig()?.environment ?? DEFAULT_ENVIRONMENT;
    if (current === name) {
      info(`Already on "${name}".`);
      return { environment: name, switched: false };
    }

    const environments = await fetchEnvironments(projectId);
    const exists = (environment: string) => environments.some((candidate) => candidate.name === environment);
    if (args.create) {
      if (exists(name)) throw new UsageError(`"${name}" already exists.`, `gitgone switch ${name}`);
      setLocalConfig({ environment: name });
      success(`Switched to the new environment "${name}"`, 'gitgone push creates it from your .env');
      return { environment: name, switched: true, created: true };
    }
    if (!exists(name)) throw new UsageError(`"${name}" does not exist.`, `gitgone switch -c ${name}`);

    const privateKey = await unlockVault(ctx);
    if (envFileExists()) {
      const local = readEnvFile();
      const start = await startingPoint(projectId, current, privateKey, !exists(current));
      if (hasLocalChanges(start, local)) {
        if (!ctx.interactive || ctx.yes) {
          throw new UsageError(`Your .env has changes not pushed to "${current}".`, 'gitgone push, or gitgone stash');
        }
        const choice = await ask.select({
          message: `Your .env has changes not pushed to "${current}".`,
          options: [
            { label: 'Stash them', value: 'stash', hint: 'gitgone stash pop brings them back' },
            { label: 'Cancel', value: 'cancel' },
          ],
        });
        if (choice === 'cancel') {
          warn('Switch cancelled.');
          return { environment: current, switched: false };
        }
        saveStash(projectId, current, start.version, local);
        info(`Stashed your changes to "${current}".`);
      }
    }

    const { projectKey } = await fetchEnvironmentKey(projectId, name, privateKey);
    const latest = await fetchLatest(projectId, name);
    setLocalConfig({ environment: name });
    if (!latest) {
      writeEnvFile(emptyEnvFile(name));
      success(`Switched to "${name}": it has no secrets yet`, 'gitgone push');
    } else {
      writeEnvFile(await decryptLatest(latest, projectKey, projectId, name));
      markSynced(projectId, name, latest.version);
      success(`Switched to "${name}" v${latest.version}`);
    }
    if (folderStashes(projectId).some((entry) => entry.environment === name)) {
      info(`You have stashed changes for "${name}".`, 'gitgone stash pop');
    }
    return { environment: name, switched: true, version: latest?.version ?? null };
  },
});
