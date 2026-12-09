import { execute, type GitgoneCommand } from '@/cli/command.js';
import { reportError } from '@/cli/errors.js';
import { appStore, withAppIO } from '@/app/bridge.js';

export type AppAction = {
  path: string[];
  line: string;
  description: string;
  command: GitgoneCommand<any>;
  terminal: boolean;
};

const HIDDEN = new Set(['export']);
const TERMINAL = new Set(['run', 'login', 'update']);

export function listActions(root: GitgoneCommand<any>): AppAction[] {
  const actions: AppAction[] = [];
  const visit = (command: GitgoneCommand<any>, path: string[]) => {
    if (command.run && path.length > 0) {
      actions.push({
        path,
        line: `gitgone ${path.join(' ')}`,
        description: command.meta.description,
        command,
        terminal: TERMINAL.has(path[0]),
      });
    }
    for (const [name, child] of Object.entries(command.subCommands ?? {})) {
      if (!HIDDEN.has(name)) visit(child, [...path, name]);
    }
  };
  visit(root, []);
  return actions;
}

export const findAction = (actions: AppAction[], path: string[]) => {
  const line = `gitgone ${path.join(' ')}`;
  return actions.find((action) => action.line === line);
};

export const matchesWords = (text: string, query: string) => {
  const haystack = text.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word));
};

export const matchActions = (actions: AppAction[], query: string) =>
  actions.filter((action) => matchesWords(`${action.line} ${action.description}`, query));

export async function runAction(action: AppAction, args: string[] = []): Promise<boolean> {
  appStore.log('');
  appStore.log(`$ ${[action.line, ...args].join(' ')}`);
  return withAppIO(async () => {
    try {
      await execute(action.command, args);
      return true;
    } catch (error) {
      reportError(error, { json: false });
      return false;
    }
  });
}

export async function loadJson<T>(action: AppAction | undefined, args: string[] = []): Promise<T | null> {
  if (!action) return null;
  return withAppIO(async () => {
    try {
      return ((await execute(action.command, [...args, '--json'])) as T) ?? null;
    } catch {
      return null;
    }
  }, { quiet: true });
}
