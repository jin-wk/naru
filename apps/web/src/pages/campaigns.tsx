import { Link, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { CampaignForm } from '../components/campaign-form';
import { CampaignIcon } from '../components/icons';
import {
  Badge,
  Button,
  EmptyState,
  ErrorMessage,
  Loading,
  PageHeader,
  Surface,
} from '../components/ui';
import { audienceLabel, scheduleLabel } from '../lib/campaign';
import { channelLabel, formatDate, formatRelative } from '../lib/format';
import { useCampaigns, useChannels } from '../lib/queries';

export function CampaignsPage() {
  const { projectId } = useParams({ from: '/projects/$projectId/campaigns' });

  return <Campaigns key={projectId} projectId={projectId} />;
}

function Campaigns({ projectId }: { projectId: string }) {
  const [composing, setComposing] = useState(false);
  const campaigns = useCampaigns(projectId);
  const channels = useChannels(projectId);
  const channelName = new Map(channels.data?.data.map((channel) => [channel.id, channel.name]));
  const rows = campaigns.data?.pages.flatMap((page) => page.data) ?? [];
  const createButton = (
    <Button onClick={() => setComposing(true)}>
      <CampaignIcon />새 캠페인
    </Button>
  );

  return (
    <>
      <PageHeader
        title="캠페인"
        description="정해진 일정마다 같은 받는 사람 목록에 자동으로 보냅니다. 실행마다 대량 발송이 하나씩 만들어집니다."
        action={createButton}
      />
      <ErrorMessage error={campaigns.error} />
      <Surface className="overflow-visible!">
        {campaigns.isPending && <Loading />}
        {campaigns.data && rows.length === 0 && (
          <EmptyState
            title="아직 캠페인이 없습니다"
            description="매일 아침 9시처럼 반복해서 보낼 내용을 만들어 보세요."
            action={createButton}
          />
        )}
        {rows.length > 0 && (
          <table className="data-table sticky-head">
            <thead>
              <tr>
                <th>캠페인</th>
                <th>일정</th>
                <th className="max-md:hidden">채널</th>
                <th>다음 실행</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((campaign) => (
                <tr key={campaign.id} className="relative">
                  <td className="w-full max-w-0">
                    <Link
                      to="/projects/$projectId/campaigns/$campaignId"
                      params={{ projectId, campaignId: campaign.id }}
                      className="block truncate font-semibold outline-none after:absolute after:inset-0 hover:underline focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent"
                    >
                      {campaign.name}
                    </Link>
                    <p className="text-xs text-muted">{audienceLabel(campaign.recipientCount)}</p>
                  </td>
                  <td className="whitespace-nowrap">
                    {scheduleLabel(campaign)}
                    <p className="text-xs text-muted">{campaign.timezone}</p>
                  </td>
                  <td className="whitespace-nowrap text-muted max-md:hidden">
                    {channelLabel(channelName.get(campaign.channelId) ?? '삭제된 채널')}
                  </td>
                  <td className="whitespace-nowrap">
                    {campaign.enabled && campaign.nextRunAt ? (
                      <span title={formatDate(campaign.nextRunAt)}>
                        {formatRelative(campaign.nextRunAt)}
                      </span>
                    ) : (
                      <Badge tone="gray">중지됨</Badge>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Surface>
      {campaigns.hasNextPage && (
        <Button
          variant="secondary"
          disabled={campaigns.isFetchingNextPage}
          onClick={() => void campaigns.fetchNextPage()}
        >
          더 보기
        </Button>
      )}
      <CampaignForm projectId={projectId} open={composing} onClose={() => setComposing(false)} />
    </>
  );
}
