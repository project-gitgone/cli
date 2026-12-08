import spawn from 'cross-spawn';
import { defineGitgoneCommand } from '@/cli/command.js';
import { UsageError } from '@/cli/errors.js';
import { version } from '@/cli/version.js';
import { detectInstaller, isNewer, latestVersion } from '@/services/update.js';
import { ask } from '@/ui/ask.js';
import { info, success, warn } from '@/ui/messages.js';
import { spinner } from '@/ui/spinner.js';

const run = (command: string, args: string[]) =>
  new Promise<number>((resolve) => {
    const child = spawn(command, args, { stdio: 'inherit' });
    child.on('error', () => resolve(-1));
    child.on('exit', (code) => resolve(code ?? 1));
  });

export const updateCommand = defineGitgoneCommand({
  meta: {
    name: 'update',
    description: 'Update the GitGone CLI to the latest version',
    group: 'Getting started',
    examples: ['gitgone update', 'gitgone update --check'],
  },
  args: { check: { type: 'boolean', description: 'Only tell whether a new version exists' } },
  run: async ({ args }) => {
    const progress = spinner('Looking for a new version...');
    let latest: string;
    try {
      latest = await latestVersion();
    } catch {
      progress.stop();
      throw new UsageError('Could not reach the npm registry.', 'check your connection, then run the command again');
    }
    progress.stop();

    if (!isNewer(latest)) {
      success(`GitGone CLI v${version} is up to date`);
      return { current: version, latest, updated: false };
    }
    info(`GitGone CLI v${latest} is available (you have v${version}).`);
    if (args.check) return { current: version, latest, updated: false };

    const installer = detectInstaller();
    if (installer.kind === 'npx') {
      info('You run GitGone with npx: it picks the latest version when you ask for it.', 'npx @project-gitgone/cli@latest');
      return { current: version, latest, updated: false };
    }
    if (installer.kind === 'source') {
      warn('This copy of GitGone was not installed from npm: update it where it comes from.');
      return { current: version, latest, updated: false };
    }

    const command = `${installer.command} ${installer.args.join(' ')}`;
    const accepted = await ask.confirm({ message: `Run "${command}"?` });
    if (!accepted) {
      warn('Update cancelled.');
      return { current: version, latest, updated: false };
    }
    const code = await run(installer.command, installer.args);
    if (code !== 0) {
      throw new UsageError(`The update with ${installer.name} did not succeed.`, `run it yourself: ${command}`);
    }
    success(`Updated to v${latest}`);
    return { current: version, latest, updated: true };
  },
});
