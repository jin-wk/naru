import { useQuery } from '@tanstack/react-query';
import { useApi } from './api';
import type { ApiKey, Channel, List, Me, Project } from './types';

export const queryKeys = {
  me: ['me'] as const,
  projects: ['projects'] as const,
  apiKeys: (projectId: string) => ['api-keys', projectId] as const,
  channels: (projectId: string) => ['channels', projectId] as const,
};

export function useMe() {
  const api = useApi();

  return useQuery({ queryKey: queryKeys.me, queryFn: () => api<Me>('/v1/me') });
}

export function useProjects() {
  const api = useApi();

  return useQuery({
    queryKey: queryKeys.projects,
    queryFn: () => api<List<Project>>('/v1/projects'),
  });
}

export function useApiKeys(projectId: string) {
  const api = useApi();

  return useQuery({
    queryKey: queryKeys.apiKeys(projectId),
    queryFn: () => api<List<ApiKey>>(`/v1/projects/${projectId}/api-keys`),
  });
}

export function useChannels(projectId: string) {
  const api = useApi();

  return useQuery({
    queryKey: queryKeys.channels(projectId),
    queryFn: () => api<List<Channel>>(`/v1/channels?projectId=${encodeURIComponent(projectId)}`),
  });
}
