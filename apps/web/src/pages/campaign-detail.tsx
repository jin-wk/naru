import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { CampaignForm } from '../components/campaign-form';
import { CampaignRunBadge } from '../components/status';
import {
  Badge,
  Button,
  EmptyState,
  ErrorMessage,
  Loading,
  PageHeader,
  Surface,
} from '../components/ui';
import { useApi } from '../lib/api';
import { audienceLabel, runReason, scheduleLabel } from '../lib/campaign';
import { formatDate, formatRelative } from '../lib/format';
import {
  campaignsPath,
  queryKeys,
  useCampaign,
  useCampaignRuns,
  useChannels,
} from '../lib/queries';
import type { Campaign } from '../lib/types';

export function CampaignDetailPage() {
  const { projectId, campaignId } = useParams({
    from: '/projects/$projectId/campaigns/$campaignId',
  });

  return <CampaignDetail key={campaignId} projectId={projectId} campaignId={campaignId} />;
}

function CampaignDetail({ projectId, campaignId }: { projectId: string; campaignId: string }) {
  const api = useApi();
  const client = useQueryClient();
  const navigate = useNavigate();
  const campaign = useCampaign(projectId, campaignId);
  const runs = useCampaignRuns(projectId, campaignId);
  const channels = useChannels(projectId);
  const [editing, setEditing] = useState(false);
  // 폼은 열 때마다 새로 시작한다. 실행될 때마다 바뀌는 updatedAt을 키로 쓰면 열려 있는 입력이 지워진다.
  const [opened, setOpened] = useState(0);
  const refresh = () => client.invalidateQueries({ queryKey: queryKeys.campaigns(projectId) });

  const toggle = useMutation({
    mutationFn: (enabled: boolean) =>
      api<Campaign>(`${campaignsPath(projectId)}/${campaignId}`, {
        method: 'PATCH',
        body: { enabled },
      }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: () => api<void>(`${campaignsPath(projectId)}/${campaignId}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await refresh();
      await navigate({ to: '/projects/$projectId/campaigns', params: { projectId } });
    },
  });

  if (campaign.isPending) {
    return <Loading />;
  }

  if (campaign.error || !campaign.data) {
    return <ErrorMessage error={campaign.error} />;
  }

  const data = campaign.data;
  const channel = channels.data?.data.find((item) => item.id === data.channelId);
  const rows = runs.data?.pages.flatMap((page) => page.data) ?? [];

  return (
    <>
      <PageHeader
        title={data.name}
        description={`${scheduleLabel(data)} · ${data.timezone} · ${audienceLabel(data.recipientCount)} · ${
          channel?.name ?? '삭제된 채널'
        }`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            {data.enabled ? <Badge tone="green">진행 중</Badge> : <Badge tone="gray">중지됨</Badge>}
            <Button
              variant="secondary"
              onClick={() => {
                setOpened((count) => count + 1);
                setEditing(true);
              }}
            >
              수정
            </Button>
            <Button
              variant="secondary"
              disabled={toggle.isPending}
              onClick={() => toggle.mutate(!data.enabled)}
            >
              {data.enabled ? '중지' : '다시 시작'}
            </Button>
            <Button
              variant="secondary"
              disabled={remove.isPending}
              onClick={() => {
                if (
                  window.confirm(
                    `"${data.name}" 캠페인을 삭제할까요? 실행 기록도 함께 지워지고, 이미 만든 대량 발송은 남습니다.`,
                  )
                ) {
                  remove.mutate();
                }
              }}
            >
              삭제
            </Button>
          </div>
        }
      />
      <ErrorMessage error={toggle.error ?? remove.error} />
      <Surface className="space-y-1 p-4 text-sm">
        <p>
          <span className="text-muted">다음 실행 </span>
          {data.enabled && data.nextRunAt
            ? `${formatDate(data.nextRunAt)} (${formatRelative(data.nextRunAt)})`
            : '중지되어 있습니다'}
        </p>
        <p className="truncate text-muted">{data.subject ?? data.text ?? '템플릿으로 보냅니다'}</p>
      </Surface>
      <h2 className="text-sm font-semibold">실행 기록</h2>
      <ErrorMessage error={runs.error} />
      <Surface className="overflow-visible!">
        {runs.isPending && <Loading />}
        {runs.data && rows.length === 0 && (
          <EmptyState
            title="아직 실행된 적이 없습니다"
            description="예정 시각이 되면 여기에 결과가 남습니다. 실패하거나 건너뛴 실행도 사유와 함께 남습니다."
          />
        )}
        {rows.length > 0 && (
          <table className="data-table sticky-head">
            <thead>
              <tr>
                <th>예정 시각</th>
                <th>결과</th>
                <th>내용</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((run) => (
                <tr key={run.id}>
                  <td className="whitespace-nowrap" title={formatRelative(run.occurrenceAt)}>
                    {formatDate(run.occurrenceAt)}
                  </td>
                  <td>
                    <CampaignRunBadge status={run.status} />
                  </td>
                  <td className="w-full text-muted">
                    {run.batchId ? (
                      <Link
                        to="/projects/$projectId/batches/$batchId"
                        params={{ projectId, batchId: run.batchId }}
                        className="font-medium text-accent underline"
                      >
                        대량 발송 보기
                      </Link>
                    ) : (
                      runReason(run.reason)
                    )}
                    {run.reason === 'USAGE_LIMIT_EXCEEDED' && run.detail && (
                      <span className="text-xs">
                        {' '}
                        (필요 {String(run.detail.requested)}건, 남은 양{' '}
                        {Math.max(0, Number(run.detail.limit) - Number(run.detail.used))}건)
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Surface>
      {runs.hasNextPage && (
        <Button
          variant="secondary"
          disabled={runs.isFetchingNextPage}
          onClick={() => void runs.fetchNextPage()}
        >
          더 보기
        </Button>
      )}
      <CampaignForm
        key={opened}
        projectId={projectId}
        campaign={data}
        open={editing}
        onClose={() => setEditing(false)}
      />
    </>
  );
}
