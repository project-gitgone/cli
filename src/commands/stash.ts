import dotenv from 'dotenv';
import { ENV_ARG, defineGitgoneCommand } from '@/cli/command.js';
import { UsageError } from '@/cli/errors.js';
import { getLocalConfig } from '@/lib/config.js';
import { mergeEnv, sameEnv } from '@/services/env-content.js';
import { fetchEnvironmentKey } from '@/services/keyring.js';
import { decryptLatest, fetchLatest } from '@/services/snapshots.js';
import { dropStash, folderStashes, openStash, saveStash } from '@/services/stash.js';
import { syncedVersion, versionContent } from '@/services/sync.js';
import { ask } from '@/ui/ask.js';
import { conflictResolver, stashSides } from '@/ui/conflicts.js';
import { emptyEnvFile, envFileExists, readEnvFile, writeEnvFile } from '@/ui/env-file.js';
import { info, success, warn } from '@/ui/messages.js';
import { writeLine } from '@/ui/output.js';
import { table } from '@/ui/table.js';
import { linkedProject, resolveEnvironment, unlockVault } from '@/commands/shared.js';

export type StartingPoint = { version: number | null; content: string | null };

export async function startingPoint(projectId: string, environment: string, privateKey: string, isNew = false): Promise<StartingPoint> {
  if (isNew) return { version: null, content: null };
  const { projectKey } = await fetchEnvironmentKey(projectId, environment, privateKey);
  const synced = syncedVersion(projectId, environment);
  if (synced !== undefined) {
    const content = await versionContent(projectId, environment, synced, projectKey);
    if (content !== null) return { version: synced, content };
  }
  const latest = await fetchLatest(projectId, environment);
  if (!latest) return { version: null, content: null };
  return { version: latest.version, content: await decryptLatest(latest, projectKey, projectId, environment) };
}

export const hasLocalChanges = (start: StartingPoint, local: string) =>
  start.content === null ? Object.keys(dotenv.parse(local)).length > 0 : !sameEnv(local, start.content);

const latestStash = (projectId: string) => {
  const entry = folderStashes(projectId).at(-1);
  if (!entry) throw new UsageError('No stash in this folder.', 'gitgone stash');
  return entry;
};

const pop = defineGitgoneCommand({
  meta: { name: 'pop', description: 'Apply the last stash to the .env and drop it' },
  run: async ({ ctx }) => {
    const { projectId } = linkedProject();
    const entry = latestStash(projectId);
    const current = getLocalConfig()?.environment;
    if (current && current !== entry.environment) {
      throw new UsageError(`The last stash belongs to "${entry.environment}", not "${current}".`, `gitgone switch ${entry.environment}`);
    }
    const privateKey = await unlockVault(ctx);
    const stashed = openStash(entry, privateKey);
    const local = envFileExists() ? readEnvFile() : '';

    let result = stashed;
    if (local && !sameEnv(local, stashed)) {
      const { projectKey } = await fetchEnvironmentKey(projectId, entry.environment, privateKey);
      const base =
        entry.baseVersion === null
          ? emptyEnvFile(entry.environment)
          : await versionContent(projectId, entry.environment, entry.baseVersion, projectKey);
      if (base === null) {
        const replace = await ask.confirm({ message: 'The version this stash started from is gone. Replace your .env with the stash?' });
        if (!replace) {
          warn('Stash kept.', 'gitgone stash list');
          return { applied: false };
        }
      } else {
        result = (await mergeEnv(base, local, stashed, conflictResolver(stashSides(entry)))).content;
      }
    }

    writeEnvFile(result);
    dropStash(entry.id);
    success(`Applied the stash of "${entry.environment}" to .env`, 'gitgone push');
    return { applied: true, environment: entry.environment };
  },
});

const list = defineGitgoneCommand({
  meta: { name: 'list', description: 'List the stashes of this folder' },
  run: () => {
    const { projectId } = linkedProject();
    const entries = folderStashes(projectId);
    if (entries.length === 0) {
      info('No stash in this folder.');
      return [];
    }
    writeLine(
      table(
        entries
          .map((entry, index) => ({
            stash: String(index),
            environment: entry.environment,
            'based on': entry.baseVersion === null ? '-' : `v${entry.baseVersion}`,
            date: new Date(entry.createdAt).toLocaleString(),
          }))
          .reverse(),
      ),
    );
    return entries.map(({ environment, baseVersion, createdAt }) => ({ environment, baseVersion, createdAt }));
  },
});

const drop = defineGitgoneCommand({
  meta: { name: 'drop', description: 'Delete the last stash' },
  run: async () => {
    const { projectId } = linkedProject();
    const entry = latestStash(projectId);
    const accepted = await ask.confirm({ message: `Delete the last stash of "${entry.environment}"? Its changes are lost.`, initial: false });
    if (!accepted) {
      warn('Stash kept.');
      return { dropped: false };
    }
    dropStash(entry.id);
    success('Stash deleted');
    return { dropped: true };
  },
});

export const stashCommand = defineGitgoneCommand({
  meta: {
    name: 'stash',
    description: 'Set aside the changes of the .env that are not pushed yet',
    group: 'Secrets',
    examples: ['gitgone stash', 'gitgone stash pop', 'gitgone stash list'],
  },
  args: { ...ENV_ARG },
  subCommands: { pop, list, drop },
  run: async ({ args, ctx }) => {
    const { projectId } = linkedProject();
    if (!envFileExists()) throw new UsageError('No .env file in this folder.');
    const { name: environment, isNew } = await resolveEnvironment(ctx, projectId, args.env, { allowNew: true });
    const privateKey = await unlockVault(ctx);
    const local = readEnvFile();
    const start = await startingPoint(projectId, environment, privateKey, isNew);
    if (!hasLocalChanges(start, local)) {
      info('No local changes to stash.');
      return { stashed: false };
    }
    saveStash(projectId, environment, start.version, local);
    writeEnvFile(start.content ?? emptyEnvFile(environment));
    success(
      start.version === null ? 'Stashed your changes: .env is empty again' : `Stashed your changes: .env is back to "${environment}" v${start.version}`,
      'gitgone stash pop',
    );
    return { stashed: true, environment, baseVersion: start.version };
  },
});
