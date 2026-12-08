import crypto from 'node:crypto';
import fs from 'node:fs';
import { finished } from 'node:stream/promises';
import spawn from 'cross-spawn';
import dotenv from 'dotenv';
import { ENV_ARG, defineGitgoneCommand, requireArg } from '@/cli/command.js';
import type { CliContext } from '@/cli/context.js';
import { UsageError } from '@/cli/errors.js';
import { rotateKey } from '@/flows/rotation.js';
import { commentsOnly, countChanges, diffVariables } from '@/services/diff.js';
import { mergeEnv, sameEnv, validateEnv } from '@/services/env-content.js';
import { changesSince, markSynced, syncedVersion } from '@/services/sync.js';
import { environmentKeyring, fetchEnvironmentKey, initializeEnvironmentKey } from '@/services/keyring.js';
import { decryptLatest, fetchHistory, fetchLatest, fetchVersion, inMemoryIfRequired, pushSnapshot, readVersion } from '@/services/snapshots.js';
import { createMasker, maskableValues } from '@/services/mask.js';
import { readWithToken, tokenFromEnv } from '@/services/token-access.js';
import { fetchProject } from '@/services/workspace.js';
import { ask } from '@/ui/ask.js';
import { changeLines } from '@/ui/changes.js';
import { emptyEnvFile, envFileExists, readEnvFile, writeEnvFile } from '@/ui/env-file.js';
import { info, note, success, warn } from '@/ui/messages.js';
import { writeLine } from '@/ui/output.js';
import { spinner } from '@/ui/spinner.js';
import { table } from '@/ui/table.js';
import { askToTrust } from '@/ui/trust.js';
import { assertValidEnv, conflictResolver, serverSides } from '@/ui/conflicts.js';
import { linkedProject, resolveEnvironment, unlockVault } from '@/commands/shared.js';

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

async function mergeServerChanges(
  projectId: string,
  environment: string,
  projectKey: string,
  local: string,
  latest: { version: number; content: string },
) {
  const synced = syncedVersion(projectId, environment);
  if (synced === undefined || synced >= latest.version) return local;
  const { base, newer } = await changesSince(projectId, environment, synced, projectKey);
  if (base === null) {
    warn(`v${synced}, the version your .env started from, is no longer on the server: compare carefully before pushing.`);
    return local;
  }
  if (sameEnv(base, local)) return latest.content;
  info(`"${environment}" moved from v${synced} to v${latest.version} since your last sync: merging it into your .env.`);
  return (await mergeEnv(base, local, latest.content, conflictResolver(serverSides(synced, newer)))).content;
}

function warnUnmerged(projectId: string, environment: string, latest: { version: number }) {
  const synced = syncedVersion(projectId, environment);
  if (synced === undefined || synced >= latest.version) return;
  warn(
    `"${environment}" is at v${latest.version}, pushed since your last sync (v${synced}). This project keeps secrets in memory only, so they cannot be merged into your .env: changes marked ~ or - below may undo someone else's.`,
  );
}

export const pushCommand = defineGitgoneCommand({
  meta: {
    name: 'push',
    description: 'Encrypt the local .env and send it to the server',
    group: 'Secrets',
    examples: ['gitgone push', 'gitgone push -e production --yes'],
  },
  args: { ...ENV_ARG },
  run: async ({ args, ctx }) => {
    const { projectId } = linkedProject();
    if (!envFileExists()) throw new UsageError('No .env file in this folder.', 'gitgone pull');
    let content = readEnvFile();
    assertValidEnv(validateEnv(content));
    const environment = await resolveEnvironment(ctx, projectId, args.env, { allowNew: true });
    const privateKey = await unlockVault(ctx);

    const progress = spinner('Unlocking your vault...');
    let server = '';
    let existingKey: Awaited<ReturnType<typeof fetchEnvironmentKey>> | undefined;
    let latestVersion: number | null = null;
    if (!environment.isNew) {
      progress.update('Comparing with the server...');
      existingKey = await fetchEnvironmentKey(projectId, environment.name, privateKey);
      const { value: latest, memoryOnly } = await inMemoryIfRequired((mode) => fetchLatest(projectId, environment.name, mode));
      progress.stop();
      if (latest && memoryOnly) {
        latestVersion = latest.version;
        server = await decryptLatest(latest, existingKey.projectKey, projectId, environment.name);
        warnUnmerged(projectId, environment.name, latest);
      } else if (latest) {
        latestVersion = latest.version;
        server = await decryptLatest(latest, existingKey.projectKey, projectId, environment.name);
        const merged = await mergeServerChanges(projectId, environment.name, existingKey.projectKey, content, {
          version: latest.version,
          content: server,
        });
        if (!sameEnv(merged, content)) {
          assertValidEnv(validateEnv(merged));
          writeEnvFile(merged);
          markSynced(projectId, environment.name, latest.version);
          info(`Your .env now includes the changes of v${latest.version}.`);
          content = merged;
        }
      }
    }
    progress.stop();

    const changes = diffVariables(dotenv.parse(server), dotenv.parse(content));
    const comments = commentsOnly(changes, server, content);
    if (!environment.isNew && countChanges(changes) === 0 && !comments) {
      if (latestVersion !== null) markSynced(projectId, environment.name, latestVersion);
      info(`Nothing to push: "${environment.name}" is up to date.`);
      return { pushed: false, environment: environment.name, changes };
    }

    note(environment.isNew ? `New environment "${environment.name}"` : `Changes to "${environment.name}"`, changeLines(changes, comments));
    const count = countChanges(changes) + (comments ? 1 : 0);
    const accepted = await ask.confirm({ message: `Push ${plural(count, 'change')} to "${environment.name}"?`, initial: true });
    if (!accepted) {
      warn('Push cancelled.');
      return { pushed: false, environment: environment.name, changes };
    }

    const sending = spinner('Encrypting and sending...');
    const key = existingKey ?? (await initializeEnvironmentKey(projectId, environment.name, askToTrust));
    const snapshot = await pushSnapshot(projectId, environment.name, content, key, privateKey);
    markSynced(projectId, environment.name, snapshot.version);
    sending.succeed(`Pushed "${environment.name}" v${snapshot.version}`);

    if (key.scope === 'project' && key.canSeparate) {
      if (ctx.interactive && !ctx.yes) {
        const separate = await ask.confirm({ message: `"${environment.name}" still shares the project key. Give it a key of its own now?` });
        if (separate) await rotateKey(environmentKeyring(projectId, environment.name), environment.name, privateKey);
      } else {
        info(`"${environment.name}" still shares the project key.`, `gitgone env rotate ${environment.name}`);
      }
    }
    return { pushed: true, environment: environment.name, version: snapshot.version, changes };
  },
});

type Pulled = { environment: string; version: number | null; content: string | null; projectId?: string; projectKey?: string };

async function readTokenEnvironment(token: string, wanted: string | undefined): Promise<Pulled> {
  const progress = spinner('Fetching secrets with GITGONE_TOKEN...');
  const read = await readWithToken(token);
  progress.stop();
  if (read && wanted && read.environment !== wanted) {
    throw new UsageError(`This token reads "${read.environment}", not "${wanted}".`, 'remove -e, or use the token of that environment');
  }
  return read ?? { environment: wanted ?? 'the token environment', version: null, content: null };
}

async function readAsMember(ctx: CliContext, wanted: string | undefined): Promise<Pulled> {
  const { projectId } = linkedProject();
  const { name: environment } = await resolveEnvironment(ctx, projectId, wanted);
  const privateKey = await unlockVault(ctx);
  const progress = spinner('Fetching and decrypting secrets...');
  const { projectKey } = await fetchEnvironmentKey(projectId, environment, privateKey);
  const snapshot = await fetchLatest(projectId, environment);
  progress.stop();
  if (!snapshot) return { environment, version: null, content: null, projectId, projectKey };
  return {
    environment,
    version: snapshot.version,
    content: await decryptLatest(snapshot, projectKey, projectId, environment),
    projectId,
    projectKey,
  };
}

async function mergeLocalChanges(pulled: Pulled & { version: number; content: string }, local: string) {
  const { projectId, projectKey, environment, version, content } = pulled;
  if (!projectId || !projectKey) return null;
  const synced = syncedVersion(projectId, environment);
  if (synced === undefined || synced > version) return null;
  if (synced === version) return local;
  const { base, newer } = await changesSince(projectId, environment, synced, projectKey);
  if (base === null) return null;
  return (await mergeEnv(base, local, content, conflictResolver(serverSides(synced, newer)))).content;
}

export const pullCommand = defineGitgoneCommand({
  meta: {
    name: 'pull',
    description: 'Download and decrypt secrets into the local .env',
    group: 'Secrets',
    examples: ['gitgone pull', 'gitgone pull -e staging --yes', 'GITGONE_TOKEN=v2.… gitgone pull --yes'],
  },
  args: { ...ENV_ARG },
  run: async ({ args, ctx }) => {
    const token = tokenFromEnv();
    const pulled = token ? await readTokenEnvironment(token, args.env) : await readAsMember(ctx, args.env);
    const { environment, version, content } = pulled;
    const synced = () => {
      if (pulled.projectId && version !== null) markSynced(pulled.projectId, environment, version);
    };

    if (content === null || version === null) {
      if (!envFileExists()) writeEnvFile(emptyEnvFile(environment));
      warn(`"${environment}" has no secrets yet.`, 'gitgone push');
      return { environment, version: null, changes: diffVariables({}, {}), file: '.env' };
    }

    if (!envFileExists()) {
      writeEnvFile(content);
      synced();
      success(`Pulled "${environment}" v${version} into .env`);
      return { environment, version, changes: diffVariables({}, dotenv.parse(content)), file: '.env' };
    }

    const local = readEnvFile();
    const changes = diffVariables(dotenv.parse(local), dotenv.parse(content));
    if (sameEnv(local, content)) {
      synced();
      info(`.env is already up to date with "${environment}" v${version}.`);
      return { environment, version, changes, file: '.env' };
    }

    const merged = await mergeLocalChanges({ ...pulled, version, content }, local);
    if (merged !== null) {
      if (sameEnv(merged, local)) {
        synced();
        info(`.env is based on "${environment}" v${version}, with changes not pushed yet.`, 'gitgone push');
        return { environment, version, changes, file: '.env', written: false };
      }
      writeEnvFile(merged);
      synced();
      if (sameEnv(merged, content)) success(`Pulled "${environment}" v${version} into .env`);
      else success(`Pulled "${environment}" v${version} into .env and kept your changes`, 'gitgone push');
      return { environment, version, changes: diffVariables(dotenv.parse(local), dotenv.parse(merged)), file: '.env' };
    }

    note('Changes to your local .env', changeLines(changes, commentsOnly(changes, local, content)));
    const accepted = await ask.confirm({ message: 'Overwrite your local .env?', initial: true });
    if (!accepted) {
      warn('Pull cancelled.');
      return { environment, version, changes, file: '.env', written: false };
    }
    writeEnvFile(content);
    synced();
    success(`Pulled "${environment}" v${version} into .env`);
    return { environment, version, changes, file: '.env' };
  },
});

async function serverSecrets(ctx: CliContext, projectId: string, environment: string) {
  const privateKey = await unlockVault(ctx);
  const progress = spinner('Injecting secrets...');
  const { projectKey } = await fetchEnvironmentKey(projectId, environment, privateKey);
  const snapshot = await fetchLatest(projectId, environment, 'memory');
  if (!snapshot) {
    progress.warn(`"${environment}" has no secrets yet: running with the current environment.`);
    return {};
  }
  progress.succeed(`Secrets of "${environment}" v${snapshot.version} injected`);
  return dotenv.parse(await decryptLatest(snapshot, projectKey, projectId, environment));
}

export const runCommand = defineGitgoneCommand({
  meta: {
    name: 'run',
    description: 'Run a command with the secrets in its environment',
    group: 'Secrets',
    examples: ['gitgone run -- npm start', 'gitgone run -e production -- node server.js', 'GITGONE_TOKEN=v2.… gitgone run -- npm test'],
  },
  args: {
    ...ENV_ARG,
    mask: {
      type: 'boolean',
      description: 'Hide secret values in the output (default when the output is not a terminal: CI, AI agents)',
    },
  },
  run: async ({ args, ctx, rawArgs }) => {
    const separator = rawArgs.indexOf('--');
    const commandParts = separator === -1 ? args._ : rawArgs.slice(separator + 1);
    if (!commandParts.length) throw new UsageError('No command to run.', 'gitgone run -- <command>');
    const token = tokenFromEnv();
    const secrets = token ? await tokenSecrets(token, args.env) : await memberSecrets(ctx, args.env);

    const env = { ...process.env, ...secrets };
    process.env = env;
    const shouldMask = args.mask ?? !process.stdout.isTTY;
    const stdout = shouldMask ? createMasker(maskableValues(secrets)) : null;
    const stderr = shouldMask ? createMasker(maskableValues(secrets)) : null;
    const child = spawn(commandParts.join(' '), [], {
      stdio: ['inherit', stdout ? 'pipe' : 'inherit', stderr ? 'pipe' : 'inherit'],
      env,
      shell: true,
    });
    if (stdout) child.stdout?.pipe(stdout).pipe(process.stdout);
    if (stderr) child.stderr?.pipe(stderr).pipe(process.stderr);
    child.on('close', async (code) => {
      await Promise.all([stdout, stderr].map((stream) => stream && finished(stream).catch(() => undefined)));
      process.exit(code ?? 0);
    });
    process.on('SIGINT', () => child.kill('SIGINT'));
    process.on('SIGTERM', () => child.kill('SIGTERM'));
  },
});

async function tokenSecrets(token: string, wanted: string | undefined) {
  const { environment, version, content } = await readTokenEnvironment(token, wanted);
  if (content === null) {
    warn(`"${environment}" has no secrets yet: running with the current environment.`);
    return {};
  }
  info(`Secrets of "${environment}" v${version} injected`);
  return dotenv.parse(content);
}

async function memberSecrets(ctx: CliContext, wanted: string | undefined) {
  const { projectId } = linkedProject();
  const { disallowPull } = await fetchProject(projectId);
  if (!disallowPull && envFileExists()) return dotenv.parse(readEnvFile());
  return serverSecrets(ctx, projectId, (await resolveEnvironment(ctx, projectId, wanted)).name);
}

const EXPORT_FORMATS = ['github', 'dotenv', 'shell', 'json'] as const;

const shellQuote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;

const exportLines = (format: string, content: string, variables: Record<string, string>) => {
  if (format === 'json') return `${JSON.stringify(variables)}\n`;
  if (format === 'shell') {
    return Object.entries(variables)
      .map(([name, value]) => `export ${name}=${shellQuote(value)}\n`)
      .join('');
  }
  return content.endsWith('\n') ? content : `${content}\n`;
};

function exportToGithub(variables: Record<string, string>) {
  const file = process.env.GITHUB_ENV;
  if (!file) throw new UsageError('GITHUB_ENV is not set: --format github only works in a GitHub Actions job.');
  const lines: string[] = [];
  for (const [name, value] of Object.entries(variables)) {
    for (const part of value.split('\n')) if (part.trim()) process.stdout.write(`::add-mask::${part}\n`);
    let delimiter = `GITGONE_${crypto.randomBytes(8).toString('hex')}`;
    while (value.includes(delimiter)) delimiter = `GITGONE_${crypto.randomBytes(8).toString('hex')}`;
    lines.push(`${name}<<${delimiter}`, value, delimiter);
  }
  fs.appendFileSync(file, `${lines.join('\n')}\n`);
}

export const exportCommand = defineGitgoneCommand({
  meta: {
    name: 'export',
    description: 'Write the secrets for a CI job or a tool: masked GitHub Actions variables, dotenv, shell or JSON',
    group: 'Secrets',
    examples: [
      'GITGONE_TOKEN=v2.… gitgone export --format github',
      'docker run --env-file <(gitgone export --format dotenv) app',
      'eval "$(gitgone export --format shell)"',
    ],
  },
  args: {
    ...ENV_ARG,
    format: { type: 'string', description: 'github (default in GitHub Actions), dotenv, shell or json', valueHint: 'format' },
  },
  run: async ({ args, ctx }) => {
    const format = args.format ?? (process.env.GITHUB_ACTIONS === 'true' ? 'github' : 'dotenv');
    if (!(EXPORT_FORMATS as readonly string[]).includes(format)) {
      throw new UsageError(`Unknown format "${format}".`, `use ${EXPORT_FORMATS.join(', ')}`);
    }
    const token = tokenFromEnv();
    const { environment, version, content } = token ? await readTokenEnvironment(token, args.env) : await readAsMember(ctx, args.env);
    if (content === null) throw new UsageError(`"${environment}" has no secrets yet.`);
    const variables = dotenv.parse(content);
    if (format === 'github') {
      exportToGithub(variables);
      success(`${Object.keys(variables).length} secrets of "${environment}" v${version} exported, masked in the logs`);
    } else if (!ctx.json) {
      process.stdout.write(exportLines(format, content, variables));
    }
    return { environment, version, names: Object.keys(variables), format };
  },
});

const historyRows = (entries: Awaited<ReturnType<typeof fetchHistory>>) =>
  entries.map((entry) => ({
    version: `v${entry.version}`,
    date: new Date(entry.createdAt).toLocaleString(),
    author: entry.creator?.fullName || 'Unknown',
    id: entry.id,
  }));

export const historyCommand = defineGitgoneCommand({
  meta: { name: 'history', description: 'List the versions of an environment', group: 'Secrets', examples: ['gitgone history -e production'] },
  args: { ...ENV_ARG },
  run: async ({ args, ctx }) => {
    const { projectId } = linkedProject();
    const { name: environment } = await resolveEnvironment(ctx, projectId, args.env);
    const entries = await fetchHistory(projectId, environment);
    writeLine(table(historyRows(entries)));
    return entries.map((entry) => ({
      id: entry.id,
      version: entry.version,
      createdAt: entry.createdAt,
      author: entry.creator?.fullName ?? null,
    }));
  },
});

export const rollbackCommand = defineGitgoneCommand({
  meta: {
    name: 'rollback',
    description: 'Restore a previous version as the latest one',
    group: 'Secrets',
    examples: ['gitgone rollback', 'gitgone rollback -e production --to 4 --yes'],
  },
  args: { ...ENV_ARG, to: { type: 'string', description: 'Version to restore', valueHint: 'version' } },
  run: async ({ args, ctx }) => {
    const { projectId } = linkedProject();
    const { name: environment } = await resolveEnvironment(ctx, projectId, args.env);
    const entries = await fetchHistory(projectId, environment);
    if (entries.length === 0) throw new UsageError(`"${environment}" has no version to restore.`);

    const snapshotId = await requireArg(ctx, args.to && findVersion(entries, args.to), {
      name: 'to',
      ask: () =>
        ask.select({
          message: 'Version to restore',
          options: historyRows(entries).map((row, index) => ({
            label: `${row.version}  ${row.date}`,
            hint: row.author,
            value: entries[index].id,
          })),
        }),
    });
    const target = entries.find((entry) => entry.id === snapshotId)!;
    const accepted = await ask.confirm({ message: `Restore v${target.version} of "${environment}" and update your local .env?` });
    if (!accepted) {
      warn('Rollback cancelled.');
      return { environment, restored: null };
    }

    const privateKey = await unlockVault(ctx);
    const progress = spinner('Restoring...');
    const key = await fetchEnvironmentKey(projectId, environment, privateKey);
    const { value: stored, memoryOnly } = await inMemoryIfRequired((mode) => fetchVersion(target.id, mode));
    const { content } = await readVersion(stored, key.projectKey, projectId, environment);
    const snapshot = await pushSnapshot(projectId, environment, content, key, privateKey, { rollbackOf: target.id });
    if (memoryOnly) {
      progress.succeed(`Restored v${target.version} of "${environment}" as v${snapshot.version}: this project keeps secrets in memory only, .env was not changed`);
      return { environment, restored: target.version, version: snapshot.version };
    }
    writeEnvFile(content);
    markSynced(projectId, environment, snapshot.version);
    progress.succeed(`Restored v${target.version} of "${environment}" as v${snapshot.version}, local .env updated`);
    return { environment, restored: target.version, version: snapshot.version };
  },
});

function findVersion(entries: Awaited<ReturnType<typeof fetchHistory>>, wanted: string) {
  const entry = entries.find((candidate) => String(candidate.version) === wanted.replace(/^v/, ''));
  if (!entry) throw new UsageError(`Version ${wanted} not found.`, 'gitgone history');
  return entry.id;
}
