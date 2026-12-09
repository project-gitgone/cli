import { api } from '@/api/client.js';
import type { ProjectToken } from '@/api/types.js';
import { renderError } from '@/cli/errors.js';
import { membersOf } from '@/commands/access.js';
import { exposuresPath, type Exposure } from '@/commands/rotate.js';
import { fetchTokens } from '@/commands/token.js';
import { getConfig, getLocalConfig } from '@/lib/config.js';
import { fetchDevices } from '@/services/devices.js';
import { fetchMe } from '@/services/session.js';
import { fetchEnvironments, isActive } from '@/services/environments.js';
import { fetchHistory } from '@/services/snapshots.js';
import { folderStashes } from '@/services/stash.js';
import { syncedVersion } from '@/services/sync.js';
import { relativeTime } from '@/ui/graph.js';
import { colors } from '@/ui/theme.js';

export type Button = { label: string; path: string[]; args?: string[] };

export type Row = { key: string; text: string; buttons: Button[] };

export type SectionData = { lines: string[]; rows: Row[]; buttons: Button[]; empty?: string };

export type Section = { id: string; title: string; load: () => Promise<SectionData> };

const button = (label: string, path: string, args?: string[]): Button => ({ label, path: path.split(' '), args });

const linked = () => {
  const local = getLocalConfig();
  return local?.projectId ? { projectId: local.projectId, environment: local.environment ?? null } : null;
};

const envArgs = (environment: string | null) => (environment ? ['-e', environment] : []);

const NOT_LINKED: SectionData = {
  lines: ['This folder is not linked to a project.'],
  rows: [],
  buttons: [button('Link this folder', 'init')],
};

const safely = (load: () => Promise<SectionData>) => async (): Promise<SectionData> => {
  try {
    return await load();
  } catch (error) {
    const { message, hint } = renderError(error);
    return { lines: [colors.danger(message), ...(hint ? [colors.muted(hint)] : [])], rows: [], buttons: [] };
  }
};

const home: Section = {
  id: 'home',
  title: 'Home',
  load: safely(async () => {
    const here = linked();
    if (!here) return NOT_LINKED;
    const actions = [
      button('Pull', 'pull', envArgs(here.environment)),
      button('Push', 'push', envArgs(here.environment)),
      button('Run a command', 'run'),
      button('Switch environment', 'switch'),
    ];
    if (!here.environment) {
      return { lines: ['No environment chosen for this folder yet.'], rows: [], buttons: actions };
    }
    const [history, environments, exposures] = await Promise.all([
      fetchHistory(here.projectId, here.environment),
      fetchEnvironments(here.projectId),
      api<Exposure[]>(exposuresPath(here.projectId, here.environment)).catch(() => []),
    ]);
    const latest = history[0];
    const synced = syncedVersion(here.projectId, here.environment);
    const lines = [
      `${colors.muted('Server')}   ${latest ? `v${latest.version} by ${latest.creator?.fullName ?? 'someone'}, ${relativeTime(latest.createdAt)}` : 'no version yet'}`,
      `${colors.muted('.env')}     ${synced === undefined ? 'not pulled in this folder yet' : `started from v${synced}${latest && latest.version > synced ? colors.warning(`, v${latest.version} is newer`) : ''}`}`,
    ];
    const todo: Row[] = [];
    if (exposures.length > 0) {
      todo.push({
        key: 'rotate',
        text: colors.warning('Secrets are still known by people who lost access'),
        buttons: [button('Change them', 'rotate', envArgs(here.environment))],
      });
    }
    if (environments.find((environment) => environment.name === here.environment)?.rotationRequired) {
      todo.push({
        key: 'env-rotate',
        text: colors.warning('This environment needs a new key'),
        buttons: [button('Rotate the key', 'env rotate', [here.environment])],
      });
    }
    const stashes = folderStashes(here.projectId);
    if (stashes.length > 0) {
      todo.push({
        key: 'stash',
        text: `${stashes.length} stash(es) in this folder`,
        buttons: [button('Apply the last one', 'stash pop'), button('Drop it', 'stash drop')],
      });
    }
    return { lines, rows: todo, buttons: actions, empty: 'Nothing to do.' };
  }),
};

const secrets: Section = {
  id: 'secrets',
  title: 'Secrets',
  load: safely(async () => {
    const here = linked();
    if (!here) return NOT_LINKED;
    if (!here.environment) {
      return { lines: ['Choose an environment first.'], rows: [], buttons: [button('Switch environment', 'switch')] };
    }
    const history = await fetchHistory(here.projectId, here.environment);
    return {
      lines: [`Versions of ${colors.cyan(here.environment)}`],
      rows: history.map((entry, index) => ({
        key: entry.id,
        text: `v${String(entry.version).padEnd(5)} ${(entry.creator?.fullName ?? '').padEnd(24)} ${colors.muted(relativeTime(entry.createdAt))}${index === 0 ? colors.brand('  current') : ''}`,
        buttons: index === 0 ? [] : [button(`Restore v${entry.version}`, 'rollback', ['--to', String(entry.version), ...envArgs(here.environment)])],
      })),
      buttons: [
        button('Graph of every environment', 'log'),
        button('Share by link', 'share create', envArgs(here.environment)),
        button('Stash changes', 'stash', envArgs(here.environment)),
      ],
      empty: 'No version yet: push your .env.',
    };
  }),
};

const project: Section = {
  id: 'project',
  title: 'Project',
  load: safely(async () => {
    const here = linked();
    if (!here) return NOT_LINKED;
    const [environments, tokens] = await Promise.all([
      fetchEnvironments(here.projectId),
      fetchTokens(here.projectId).catch(() => [] as ProjectToken[]),
    ]);
    const environmentRows: Row[] = environments.map((environment) => {
      const active = isActive(environment);
      const state = [
        environment.protected ? 'protected' : null,
        environment.retention ? `keeps ${environment.retention}` : null,
        active ? null : 'archived',
      ].filter(Boolean);
      return {
        key: `env:${environment.id}`,
        text: `${colors.cyan(environment.name.padEnd(20))} ${environment.snapshotCount} version(s)  ${colors.muted(state.join(' · '))}`,
        buttons: active
          ? [
              button(environment.protected ? 'Unprotect' : 'Protect', environment.protected ? 'env unprotect' : 'env protect', [environment.name]),
              button('Retention', 'env retention', [environment.name]),
              button('Rotate the key', 'env rotate', [environment.name]),
              button('Archive', 'env archive', [environment.name]),
            ]
          : [button('Restore', 'env unarchive', [environment.name]), button('Delete', 'env delete', [environment.name])],
      };
    });
    const tokenRows: Row[] = tokens.map((token) => ({
      key: `token:${token.id}`,
      text: `${colors.muted('token')} ${token.name.padEnd(20)} ${token.environment.padEnd(14)} ${colors.muted(token.expiresAt ? `expires ${token.expiresAt.slice(0, 10)}` : 'no expiry')}`,
      buttons: [button('Revoke', 'token revoke', [token.id])],
    }));
    return {
      lines: ['Environments and CI tokens'],
      rows: [...environmentRows, ...tokenRows],
      buttons: [
        button('New environment', 'env create'),
        button('New CI token', 'token create'),
        button('Project info', 'project info'),
        button('Rotate the project key', 'project rotate-key'),
      ],
      empty: 'No environment yet.',
    };
  }),
};

const access: Section = {
  id: 'access',
  title: 'Access',
  load: safely(async () => {
    const here = linked();
    if (!here) return NOT_LINKED;
    const [members, { teams }] = await Promise.all([membersOf(here.projectId), fetchMe()]);
    return {
      lines: [`${members.length} member(s) with access, ${teams.length} team(s)`],
      rows: members.map((member) => ({
        key: member.userId,
        text: `${member.user.email.padEnd(32)} ${member.role.padEnd(14)} ${colors.muted(member.source === 'team' ? 'through the team' : 'on the project')}`,
        buttons: member.source === 'project' ? [button('Revoke', 'access revoke', [member.user.email])] : [],
      })),
      buttons: [
        button('Give access', 'access grant'),
        button('Share the key', 'key share'),
        button('Teams', 'team list'),
        button('Roles', 'role list'),
        button('Audit log', 'audit'),
      ],
      empty: 'Nobody has access yet.',
    };
  }),
};

const account: Section = {
  id: 'account',
  title: 'Account',
  load: safely(async () => {
    const devices = await fetchDevices().catch(() => []);
    const current = getConfig().device;
    return {
      lines: [`${colors.muted('Account')}  ${getConfig().userEmail ?? 'not logged in'}`, colors.muted('Machines that log in without a password')],
      rows: devices.map((device) => ({
        key: device.id,
        text: `${device.name.padEnd(28)} ${colors.muted(device.lastUsedAt ? `used ${relativeTime(device.lastUsedAt)}` : 'never used')}${device.current ? colors.brand('  this machine') : ''}`,
        buttons: [button('Rename', 'device rename', [device.id]), button('Revoke', 'device revoke', [device.id])],
      })),
      buttons: [
        button('Pair a machine', 'device pair'),
        current?.protection ? button('Remove the security key', 'device unprotect') : button('Protect with a security key', 'device protect'),
        button('Change password', 'account password'),
        button('Settings', 'config get'),
        button('Log out', 'logout'),
      ],
      empty: 'No machine registered.',
    };
  }),
};

export const SECTIONS: Section[] = [home, secrets, project, access, account];
