import { api } from '@/api/client.js';

export type Environment = {
  id: string;
  name: string;
  protected: boolean;
  retention: number | null;
  snapshotCount: number;
  lastPushAt: string | null;
  keyVersion: number | null;
  rotationRequired: boolean;
  archivedAt?: string | null;
};

export const NEW_ENVIRONMENT_NAME = '__new__';

export const isActive = (item: { archivedAt?: string | null }) => !item.archivedAt;

export const fetchEnvironments = (projectId: string) => api<Environment[]>(`/api/projects/${projectId}/environments`);

export async function findEnvironment(projectId: string, name: string) {
  const environment = (await fetchEnvironments(projectId)).find((e) => e.name === name);
  if (!environment) throw new Error(`Unknown environment "${name}". Run "gitgone env list".`);
  return environment;
}

export const parseRetention = (value: string): number | null | undefined => {
  if (value === 'off') return null;
  return /^\d+$/.test(value) && Number(value) > 0 ? Number(value) : undefined;
};

const environmentPath = (projectId: string, environment: Environment) => `/api/projects/${projectId}/environments/${environment.id}`;

export const archiveEnvironment = (projectId: string, environment: Environment, archived: boolean) =>
  api<Environment>(`${environmentPath(projectId, environment)}/${archived ? 'archive' : 'unarchive'}`, { method: 'POST' });

export const deleteEnvironment = (projectId: string, environment: Environment) =>
  api(environmentPath(projectId, environment), { method: 'DELETE', body: { name: environment.name } });
