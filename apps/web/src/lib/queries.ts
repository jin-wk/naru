import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useApi } from './api';
import type {
  ApiKey,
  Channel,
  List,
  Me,
  Message,
  MessageDetail,
  MessageStatus,
  Page,
  Project,
  Template,
} from './types';

const POLL_MS = 2000;

/** 아직 결과가 정해지지 않은 메시지가 있으면 주기적으로 다시 읽는다. */
export const isInProgress = (status: MessageStatus) =>
  status === 'PENDING' || status === 'PROCESSING';

export const queryKeys = {
  me: ['me'] as const,
  projects: ['projects'] as const,
  apiKeys: (projectId: string) => ['api-keys', projectId] as const,
  channels: (projectId: string) => ['channels', projectId] as const,
  templates: (projectId: string) => ['templates', projectId] as const,
  messages: (projectId: string) => ['messages', projectId] as const,
  message: (projectId: string, messageId: string) => ['messages', projectId, messageId] as const,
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

export const messagesPath = (projectId: string) => `/v1/projects/${projectId}/messages`;

export function useMessages(projectId: string) {
  const api = useApi();

  return useInfiniteQuery({
    queryKey: queryKeys.messages(projectId),
    queryFn: ({ pageParam }) =>
      api<Page<Message>>(
        `${messagesPath(projectId)}?limit=20${pageParam ? `&cursor=${pageParam}` : ''}`,
      ),
    initialPageParam: '',
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    refetchInterval: (query) => {
      const open = query.state.data?.pages.some((page) =>
        page.data.some((message) => isInProgress(message.status)),
      );

      return open ? POLL_MS : false;
    },
  });
}

export function useMessage(projectId: string, messageId: string) {
  const api = useApi();

  return useQuery({
    queryKey: queryKeys.message(projectId, messageId),
    queryFn: () => api<MessageDetail>(`${messagesPath(projectId)}/${messageId}`),
    refetchInterval: (query) =>
      query.state.data && isInProgress(query.state.data.status) ? POLL_MS : false,
  });
}

export function useTemplates(projectId: string) {
  const api = useApi();

  return useQuery({
    queryKey: queryKeys.templates(projectId),
    queryFn: () => api<List<Template>>(`/v1/templates?projectId=${encodeURIComponent(projectId)}`),
  });
}
