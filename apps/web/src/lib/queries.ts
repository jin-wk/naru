import type { MonthlyQuota, Usage, UsageRange } from '@notifyhub/contracts';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useApi } from './api';
import type {
  ApiKey,
  Batch,
  Campaign,
  CampaignRun,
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
// 예약을 기다리는 동안에도 가끔은 다시 읽는다. 다른 곳에서 취소했을 수 있다.
const SCHEDULED_POLL_MAX_MS = 60_000;

/** 아직 결과가 정해지지 않은 메시지가 있으면 주기적으로 다시 읽는다. */
export const isInProgress = (status: MessageStatus) =>
  status === 'PENDING' || status === 'PROCESSING';

/** 예약 시각을 기다리는 중인지. 상태는 PENDING이다. */
export const isScheduled = (message: Pick<Message, 'status' | 'scheduledAt'>) =>
  message.status === 'PENDING' &&
  message.scheduledAt !== null &&
  new Date(message.scheduledAt).getTime() > Date.now();

/** 처리 중이면 2초 뒤, 예약을 기다리면 예약 시각 직후(최대 1분 뒤), 끝났으면 다시 읽지 않는다. */
function nextPoll(messages: Message[]): number | false {
  let next: number | false = false;

  for (const message of messages) {
    if (!isInProgress(message.status)) {
      continue;
    }

    const wait = isScheduled(message)
      ? Math.min(
          new Date(message.scheduledAt as string).getTime() - Date.now() + POLL_MS,
          SCHEDULED_POLL_MAX_MS,
        )
      : POLL_MS;

    next = next === false ? wait : Math.min(next, wait);
  }

  return next;
}

export const queryKeys = {
  me: ['me'] as const,
  projects: ['projects'] as const,
  apiKeys: (projectId: string) => ['api-keys', projectId] as const,
  channels: (projectId: string) => ['channels', projectId] as const,
  templates: (projectId: string) => ['templates', projectId] as const,
  messages: (projectId: string) => ['messages', projectId] as const,
  batches: (projectId: string) => ['batches', projectId] as const,
  campaigns: (projectId: string) => ['campaigns', projectId] as const,
  usage: (projectId: string) => ['usage', projectId] as const,
  quota: ['quota'] as const,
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
  state?: 'succeeded' | 'failed' | 'in_progress' | 'scheduled';
  channelId?: string;
  q?: string;
  /** 이 대량 발송의 메시지만 */
  batchId?: string;
  /** 대량 발송으로 만든 메시지를 뺀다('true'). 목록이 한 건의 대량 발송으로 덮이지 않게 한다. */
  excludeBatch?: 'true';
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
    refetchInterval: (query) =>
      nextPoll(query.state.data?.pages.flatMap((page) => page.data) ?? []),
  });
}

export const batchesPath = (projectId: string) => `/v1/projects/${projectId}/batches`;

/** 진행 중이면 2초 뒤, 예약이면 예약 시각 직후(최대 1분 뒤), 끝났으면 다시 읽지 않는다. */
function nextBatchPoll(batches: Batch[]): number | false {
  let next: number | false = false;

  for (const batch of batches) {
    const wait =
      batch.status === 'SCHEDULED'
        ? Math.min(
            new Date(batch.scheduledAt as string).getTime() - Date.now() + POLL_MS,
            SCHEDULED_POLL_MAX_MS,
          )
        : batch.status === 'EXPANDING' || batch.status === 'PROCESSING'
          ? POLL_MS
          : false;

    if (wait !== false) {
      next = next === false ? wait : Math.min(next, wait);
    }
  }

  return next;
}

export function useBatches(projectId: string) {
  const api = useApi();

  return useInfiniteQuery({
    queryKey: [...queryKeys.batches(projectId), 'list'],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: '20' });

      if (pageParam) {
        params.set('cursor', pageParam);
      }

      return api<Page<Batch>>(`${batchesPath(projectId)}?${params}`);
    },
    initialPageParam: '',
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    refetchInterval: (query) =>
      nextBatchPoll(query.state.data?.pages.flatMap((page) => page.data) ?? []),
  });
}

export function useBatch(projectId: string, batchId: string) {
  const api = useApi();

  return useQuery({
    queryKey: [...queryKeys.batches(projectId), batchId],
    queryFn: () => api<Batch>(`${batchesPath(projectId)}/${batchId}`),
    refetchInterval: (query) => (query.state.data ? nextBatchPoll([query.state.data]) : false),
  });
}

export const campaignsPath = (projectId: string) => `/v1/projects/${projectId}/campaigns`;

/** 예정 시각이 지나면 Worker가 실행한 결과를 보려고 느슨하게 다시 읽는다. */
const CAMPAIGN_POLL_MS = 30_000;

export function useCampaigns(projectId: string) {
  const api = useApi();

  return useInfiniteQuery({
    queryKey: [...queryKeys.campaigns(projectId), 'list'],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: '20' });

      if (pageParam) {
        params.set('cursor', pageParam);
      }

      return api<Page<Campaign>>(`${campaignsPath(projectId)}?${params}`);
    },
    initialPageParam: '',
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    refetchInterval: CAMPAIGN_POLL_MS,
  });
}

export function useCampaign(projectId: string, campaignId: string) {
  const api = useApi();

  return useQuery({
    queryKey: [...queryKeys.campaigns(projectId), campaignId],
    queryFn: () => api<Campaign>(`${campaignsPath(projectId)}/${campaignId}`),
    refetchInterval: CAMPAIGN_POLL_MS,
  });
}

export function useCampaignRuns(projectId: string, campaignId: string) {
  const api = useApi();

  return useInfiniteQuery({
    queryKey: [...queryKeys.campaigns(projectId), campaignId, 'runs'],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: '20' });

      if (pageParam) {
        params.set('cursor', pageParam);
      }

      return api<Page<CampaignRun>>(`${campaignsPath(projectId)}/${campaignId}/runs?${params}`);
    },
    initialPageParam: '',
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    refetchInterval: CAMPAIGN_POLL_MS,
  });
}

export function useMessage(projectId: string, messageId: string) {
  const api = useApi();

  return useQuery({
    queryKey: queryKeys.message(projectId, messageId),
    queryFn: () => api<MessageDetail>(`${messagesPath(projectId)}/${messageId}`),
    refetchInterval: (query) => (query.state.data ? nextPoll([query.state.data]) : false),
  });
}

export function useTemplates(projectId: string) {
  const api = useApi();

  return useQuery({
    queryKey: queryKeys.templates(projectId),
    queryFn: () => api<List<Template>>(`/v1/templates?projectId=${encodeURIComponent(projectId)}`),
  });
}

/** 조직 전체의 월 사용량. 프로젝트와 무관하다. */
export function useQuota() {
  const api = useApi();

  return useQuery({
    queryKey: queryKeys.quota,
    queryFn: () => api<MonthlyQuota>('/v1/analytics/quota'),
    refetchInterval: 60_000,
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
