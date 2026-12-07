import type { HistoryEntry } from '@/api/types.js';
import { getConfig, setConfig } from '@/lib/config.js';
import { decryptSnapshot } from '@/lib/crypto.js';
import { fetchHistory, fetchVersion } from '@/services/snapshots.js';

const syncKey = (projectId: string, environment: string) => `${process.cwd()}|${projectId}|${environment}`;

export const syncedVersion = (projectId: string, environment: string): number | undefined =>
  getConfig().syncedVersions?.[syncKey(projectId, environment)];

export const markSynced = (projectId: string, environment: string, version: number) =>
  setConfig('syncedVersions', { ...getConfig().syncedVersions, [syncKey(projectId, environment)]: version });

async function contentOf(entries: HistoryEntry[], projectId: string, environment: string, version: number, projectKey: string) {
  const entry = entries.find((candidate) => candidate.version === version);
  if (!entry) return null;
  return decryptSnapshot(await fetchVersion(entry.id), projectKey, { projectId, environment });
}

export async function versionContent(projectId: string, environment: string, version: number, projectKey: string) {
  return contentOf(await fetchHistory(projectId, environment), projectId, environment, version, projectKey);
}

export async function changesSince(projectId: string, environment: string, version: number, projectKey: string) {
  const entries = await fetchHistory(projectId, environment);
  return {
    base: await contentOf(entries, projectId, environment, version, projectKey),
    newer: entries.filter((entry) => entry.version > version).sort((a, b) => a.version - b.version),
  };
}
