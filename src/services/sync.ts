import { getConfig, setConfig } from '@/lib/config.js';
import { decryptSnapshot } from '@/lib/crypto.js';
import { fetchHistory, fetchVersion } from '@/services/snapshots.js';

const syncKey = (projectId: string, environment: string) => `${process.cwd()}|${projectId}|${environment}`;

export const syncedVersion = (projectId: string, environment: string): number | undefined =>
  getConfig().syncedVersions?.[syncKey(projectId, environment)];

export const markSynced = (projectId: string, environment: string, version: number) =>
  setConfig('syncedVersions', { ...getConfig().syncedVersions, [syncKey(projectId, environment)]: version });

export async function versionContent(projectId: string, environment: string, version: number, projectKey: string) {
  const entry = (await fetchHistory(projectId, environment)).find((candidate) => candidate.version === version);
  if (!entry) return null;
  return decryptSnapshot(await fetchVersion(entry.id), projectKey, { projectId, environment });
}
