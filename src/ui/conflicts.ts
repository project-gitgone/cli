import { UsageError } from '@/cli/errors.js';
import type { Conflict, EnvIssue, Resolution } from '@/services/env-content.js';
import { ask, getPromptPolicy } from '@/ui/ask.js';
import { note, warn } from '@/ui/messages.js';
import { colors } from '@/ui/theme.js';

const describe = (conflict: Conflict) =>
  conflict.names.length ? conflict.names.join(', ') : 'comments';

const preview = (lines: string[]) =>
  lines.length === 0
    ? [colors.muted('(removed)')]
    : lines.map((line) => {
        const name = line.match(/^\s*(?:export\s+)?([\w.-]+)\s*=/)?.[1];
        return name ? `${name}=${colors.muted('••••••')}` : line;
      });

export const conflictResolver = (theirs = 'Server') => async (conflict: Conflict): Promise<Resolution> => {
  const { interactive, yes } = getPromptPolicy();
  if (!interactive || yes) {
    throw new UsageError(`Conflict on ${describe(conflict)}: it was changed in your .env and in the ${theirs.toLowerCase()} version.`, 'run it again in a terminal to choose');
  }
  note(`Conflict on ${describe(conflict)}`, [
    colors.brand('Your .env'),
    ...preview(conflict.ours),
    colors.info(theirs),
    ...preview(conflict.theirs),
  ]);
  return ask.select<Resolution>({
    message: `Keep which version of ${describe(conflict)}?`,
    options: [
      { label: 'Keep mine', value: 'ours', hint: 'your .env' },
      { label: `Keep the ${theirs.toLowerCase()} version`, value: 'theirs' },
    ],
  });
};

export function assertValidEnv(issues: EnvIssue[], file = '.env') {
  if (issues.length === 0) return;
  for (const issue of issues) warn(`${file} line ${issue.line}: ${issue.message}`);
  throw new UsageError(`${file} is not valid: nothing was sent.`, `fix ${file}, then run the command again`);
}
