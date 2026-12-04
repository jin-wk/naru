import type { Usage, UsageRange } from '@notifyhub/contracts';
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
  WebhookEndpoint,
  WebhookEvent,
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
  usage: (projectId: string) => ['usage', projectId] as const,
  webhooks: (projectId: string) => ['webhooks', projectId] as const,
  webhookEvents: (webhookId: string) => ['webhook-events', webhookId] as const,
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

export interface MessageFilters {
  state?: 'succeeded' | 'failed' | 'in_progress';
  channelId?: string;
  q?: string;
}

export function useMessages(projectId: string, filters: MessageFilters = {}) {
  const api = useApi();

  return useInfiniteQuery({
    queryKey: [...queryKeys.messages(projectId), 'list', filters],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: '20' });

      for (const [name, value] of Object.entries({ ...filters, cursor: pageParam })) {
        if (value) {
          params.set(name, value);
        }
      }

      return api<Page<Message>>(`${messagesPath(projectId)}?${params}`);
    },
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

export function useUsage(projectId: string, range: UsageRange) {
  const api = useApi();

  return useQuery({
    queryKey: [...queryKeys.usage(projectId), range],
    queryFn: () => {
      const params = new URLSearchParams({
        projectId,
        range,
        utcOffsetMinutes: String(-new Date().getTimezoneOffset()),
      });

      return api<Usage>(`/v1/analytics/usage?${params}`);
    },
    refetchInterval: (query) => (query.state.data?.totals.inProgress ? POLL_MS * 2 : 30_000),
  });
}

export function useWebhooks(projectId: string) {
  const api = useApi();

  return useQuery({
    queryKey: queryKeys.webhooks(projectId),
    queryFn: () =>
      api<List<WebhookEndpoint>>(`/v1/webhooks?projectId=${encodeURIComponent(projectId)}`),
  });
}

export function useWebhookEvents(webhookId: string) {
  const api = useApi();

  return useInfiniteQuery({
    queryKey: queryKeys.webhookEvents(webhookId),
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: '20' });

      if (pageParam) {
        params.set('cursor', pageParam);
      }

      return api<Page<WebhookEvent>>(`/v1/webhooks/${webhookId}/events?${params}`);
    },
    initialPageParam: '',
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    // 열어 둔 동안 새 이벤트가 생길 수 있으므로, 대기 중인 것이 없어도 가끔 다시 읽는다.
    refetchInterval: (query) => {
      const open = query.state.data?.pages.some((page) =>
        page.data.some((event) => event.status !== 'DELIVERED' && event.status !== 'FAILED'),
      );

      return open ? POLL_MS : 10_000;
    },
  });
}
