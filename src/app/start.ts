import { createElement } from 'react';
import { render } from 'ink';
import type { GitgoneCommand } from '@/cli/command.js';
import { App, MIN_COLUMNS, MIN_ROWS } from '@/app/App.js';

export async function openApp(root: GitgoneCommand<any>): Promise<'closed' | 'too-small'> {
  if ((process.stdout.columns ?? 0) < MIN_COLUMNS || (process.stdout.rows ?? 0) < MIN_ROWS) return 'too-small';
  const instance = render(createElement(App, { root }), { alternateScreen: true, exitOnCtrlC: false, patchConsole: false });
  try {
    await instance.waitUntilExit();
  } finally {
    instance.unmount();
  }
  return 'closed';
}
