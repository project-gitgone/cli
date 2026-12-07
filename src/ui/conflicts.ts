import type { HistoryEntry } from '@/api/types.js';
import type { StashEntry } from '@/lib/config.js';
import { UsageError } from '@/cli/errors.js';
import type { Conflict, EnvIssue, Resolution } from '@/services/env-content.js';
import { variableName } from '@/services/env-content.js';
import { ask, getPromptPolicy } from '@/ui/ask.js';
import { relativeTime } from '@/ui/graph.js';
import { note, warn } from '@/ui/messages.js';
import { colors } from '@/ui/theme.js';

export type ConflictSides = { base: string; theirs: string; theirsName: string; theirsDetail?: string };

const authorOf = (entry: HistoryEntry) => entry.creator?.fullName || entry.creator?.email || 'a CI token';

export function serverSides(synced: number, newer: HistoryEntry[]): ConflictSides {
  const latest = newer.at(-1);
  if (!latest) return { base: `Before (v${synced})`, theirs: 'Server', theirsName: 'server' };
  const authors = [...new Set(newer.map(authorOf))].join(', ');
  return {
    base: `Before (v${synced})`,
    theirs: `Server (v${latest.version})`,
    theirsName: `server (v${latest.version}, ${authors})`,
    theirsDetail: `${authors} · ${relativeTime(latest.createdAt)}`,
  };
}

export const stashSides = (entry: Pick<StashEntry, 'baseVersion' | 'createdAt'>): ConflictSides => ({
  base: entry.baseVersion === null ? 'Before' : `Before (v${entry.baseVersion})`,
  theirs: 'Stash',
  theirsName: 'stash',
  theirsDetail: `stashed ${relativeTime(entry.createdAt)}`,
});

const subject = (conflict: Conflict) =>
  conflict.names.length === 0 ? 'the comments' : conflict.names.length === 1 ? conflict.names[0] : conflict.names.join(', ');

const valueOf = (line: string) => line.slice(line.indexOf('=') + 1).trim();

function side(label: string, lines: string[], reveal: boolean, detail?: string) {
  const title = label.padEnd(18);
  const suffix = detail ? `  ${colors.muted(detail)}` : '';
  if (lines.length === 0) return [`${title}${colors.muted('not set')}${suffix}`];
  if (lines.length === 1 && variableName(lines[0])) {
    return [`${title}${reveal ? valueOf(lines[0]) : colors.muted('••••••')}${suffix}`];
  }
  return [
    `${title}${suffix.trim()}`,
    ...lines.map((line) => `  ${variableName(line) && !reveal ? `${variableName(line)}=${colors.muted('••••••')}` : line}`),
  ];
}

const hasValues = (conflict: Conflict) => conflict.names.length > 0;

export const conflictResolver = (sides: ConflictSides) => async (conflict: Conflict): Promise<Resolution> => {
  const { interactive, yes } = getPromptPolicy();
  if (!interactive || yes) {
    throw new UsageError(
      `${subject(conflict)} was changed both in your .env and in the ${sides.theirsName}.`,
      'run the command again in a terminal to choose',
    );
  }

  let reveal = false;
  for (;;) {
    note(`${subject(conflict)} was ${conflict.base.length === 0 ? 'added' : 'changed'} on both sides`, [
      ...side(sides.base, conflict.base, reveal),
      ...side('Your .env', conflict.ours, reveal, 'your change'),
      ...side(sides.theirs, conflict.theirs, reveal, sides.theirsDetail),
    ]);
    const choice = await ask.select<Resolution | 'reveal'>({
      message: `Which ${subject(conflict)} do you keep?`,
      options: [
        { label: 'Keep mine', value: 'ours', hint: 'your .env' },
        { label: `Keep the ${sides.theirs.split(' ')[0].toLowerCase()}'s`, value: 'theirs', hint: sides.theirsDetail },
        ...(!reveal && hasValues(conflict) ? [{ label: 'Show the values', value: 'reveal' as const }] : []),
      ],
    });
    if (choice !== 'reveal') return choice;
    reveal = true;
  }
};

export function assertValidEnv(issues: EnvIssue[], file = '.env') {
  if (issues.length === 0) return;
  for (const issue of issues) warn(`${file} line ${issue.line}: ${issue.message}`);
  throw new UsageError(`${file} is not valid: nothing was sent.`, `fix ${file}, then run the command again`);
}
