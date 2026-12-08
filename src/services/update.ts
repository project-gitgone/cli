import { realpathSync } from 'node:fs';
import { version } from '@/cli/version.js';

const PACKAGE = '@project-gitgone/cli';

export async function latestVersion() {
  const response = await fetch(`https://registry.npmjs.org/${PACKAGE}/latest`, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`registry answered ${response.status}`);
  return ((await response.json()) as { version: string }).version;
}

const parts = (value: string) => value.split(/[.-]/).slice(0, 3).map((part) => Number.parseInt(part, 10) || 0);

export function isNewer(candidate: string, current = version) {
  const [a, b] = [parts(candidate), parts(current)];
  for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return a[index] > b[index];
  return false;
}

export type Installer = { kind: 'manager'; name: string; command: string; args: string[] } | { kind: 'npx' } | { kind: 'source' };

export function detectInstaller(script = process.argv[1] ?? ''): Installer {
  let path = script;
  try {
    path = realpathSync(script);
  } catch {}
  const target = `${PACKAGE}@latest`;
  if (/[\\/]_npx[\\/]|[\\/]dlx-/.test(path)) return { kind: 'npx' };
  if (!/[\\/]node_modules[\\/]/.test(path)) return { kind: 'source' };
  if (/[\\/]\.?pnpm[\\/]/.test(path)) return { kind: 'manager', name: 'pnpm', command: 'pnpm', args: ['add', '-g', target] };
  if (/[\\/]\.bun[\\/]/.test(path)) return { kind: 'manager', name: 'bun', command: 'bun', args: ['add', '-g', target] };
  if (/[\\/]\.?yarn[\\/]|[\\/]Yarn[\\/]/.test(path)) return { kind: 'manager', name: 'yarn', command: 'yarn', args: ['global', 'add', target] };
  return { kind: 'manager', name: 'npm', command: 'npm', args: ['install', '-g', target] };
}
