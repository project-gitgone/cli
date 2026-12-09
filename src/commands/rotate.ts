import dotenv from 'dotenv';
import { api } from '@/api/client.js';
import { defineGitgoneCommand, ENV_ARG } from '@/cli/command.js';
import { generateSecretValue } from '@/lib/crypto.js';
import { setVariables } from '@/services/env-content.js';
import { fetchEnvironmentKey } from '@/services/keyring.js';
import { pushSnapshot, readLatest } from '@/services/snapshots.js';
import { versionContent } from '@/services/sync.js';
import { ask } from '@/ui/ask.js';
import { info, note, success, warn } from '@/ui/messages.js';
import { envFileExists } from '@/ui/env-file.js';
import { colors } from '@/ui/theme.js';
import { linkedProject, resolveEnvironment, unlockVault } from '@/commands/shared.js';

export type Exposure = { id: number; user: string; version: number; since: string };
type Choice = 'generate' | 'enter' | 'skip';

export const exposuresPath = (projectId: string, environment: string) =>
  `/api/projects/${projectId}/environments/${encodeURIComponent(environment)}/exposures`;

async function exposedVariables(
  exposures: Exposure[],
  current: Record<string, string>,
  readVersion: (version: number) => Promise<string | null>,
) {
  const exposed = new Map<string, Set<string>>();
  for (const version of new Set(exposures.map((exposure) => exposure.version))) {
    const content = await readVersion(version);
    const before = content === null ? null : dotenv.parse(content);
    const users = exposures.filter((exposure) => exposure.version === version).map((exposure) => exposure.user);
    for (const [name, value] of Object.entries(current)) {
      if (before !== null && before[name] !== value) continue;
      exposed.set(name, new Set([...(exposed.get(name) ?? []), ...users]));
    }
  }
  return exposed;
}

export const rotateCommand = defineGitgoneCommand({
  meta: {
    name: 'rotate',
    description: 'Change the secrets still known by people who lost access',
    group: 'Secrets',
    examples: ['gitgone rotate -e production'],
  },
  args: { ...ENV_ARG },
  run: async ({ args, ctx }) => {
    const { projectId } = linkedProject();
    const { name: environment } = await resolveEnvironment(ctx, projectId, args.env);
    const exposures = await api<Exposure[]>(exposuresPath(projectId, environment));
    const resolveAll = () =>
      api(`${exposuresPath(projectId, environment)}/resolve`, {
        method: 'POST',
        body: { ids: exposures.map((exposure) => exposure.id) },
      });
    if (exposures.length === 0) {
      success(`No secret of "${environment}" is known by someone who lost access.`);
      return { environment, exposed: [] };
    }

    const privateKey = await unlockVault(ctx);
    const key = await fetchEnvironmentKey(projectId, environment, privateKey);
    const latest = await readLatest(projectId, environment, key);
    const current = latest ? dotenv.parse(latest.content) : {};
    const exposed = await exposedVariables(exposures, current, (version) =>
      versionContent(projectId, environment, version, key.projectKey),
    );
    if (exposed.size === 0) {
      await resolveAll();
      success(`Every secret of "${environment}" changed since access was lost.`);
      return { environment, exposed: [] };
    }

    const list = [...exposed].map(([name, users]) => ({ name, knownBy: [...users] }));
    note(
      `Still known by people who lost access to "${environment}"`,
      list.map(({ name, knownBy }) => `${colors.bold(name)}  ${colors.muted(knownBy.join(', '))}`),
    );
    if (!ctx.interactive) {
      info('Change them in a terminal.', `gitgone rotate -e ${environment}`);
      return { environment, exposed: list, rotated: [] };
    }

    const changes: Record<string, string> = {};
    for (const { name } of list) {
      const choice = await ask.select<Choice>({
        message: `${name}: new value?`,
        options: [
          { label: 'Enter the new value', value: 'enter', hint: 'after changing it at its source (API provider, database)' },
          { label: 'Generate a random value', value: 'generate', hint: 'for a secret your app owns, such as a session key' },
          { label: 'Skip for now', value: 'skip' },
        ],
      });
      if (choice === 'generate') changes[name] = generateSecretValue();
      if (choice === 'enter') {
        changes[name] = await ask.password({
          message: `New value of ${name}`,
          validate: (value) => (value ? undefined : 'Enter a value, or go back and skip it.'),
        });
      }
    }

    const rotated = Object.keys(changes);
    if (rotated.length === 0) {
      warn('Nothing changed: these secrets are still known.');
      return { environment, exposed: list, rotated };
    }
    if (!(await ask.confirm({ message: `Push a new version of "${environment}" with ${rotated.length} new value(s)?`, initial: true }))) {
      return { environment, exposed: list, rotated: [] };
    }
    const snapshot = await pushSnapshot(projectId, environment, setVariables(latest!.content, changes), key, privateKey);
    success(`Pushed "${environment}" v${snapshot.version} with ${rotated.length} new value(s)`);

    const remaining = list.filter(({ name }) => !(name in changes));
    if (remaining.length === 0) await resolveAll();
    else warn(`Still known: ${remaining.map(({ name }) => name).join(', ')}.`, `gitgone rotate -e ${environment}`);
    if (Object.keys(changes).length > 0 && envFileExists()) info('Your .env still has the old values.', 'gitgone pull');
    return { environment, exposed: list, rotated, version: snapshot.version };
  },
});
