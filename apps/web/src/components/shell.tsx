import {
  OrganizationSwitcher,
  SignedIn,
  SignedOut,
  SignInButton,
  UserButton,
  useAuth,
  useOrganization,
  useUser,
} from '@clerk/clerk-react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, Outlet, useNavigate, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { ApiError } from '../lib/api';
import { useMe, useProjects } from '../lib/queries';
import { Brand } from './brand';
import {
  BatchIcon,
  CampaignIcon,
  ChannelsIcon,
  KeyIcon,
  OverviewIcon,
  ProjectsIcon,
  SendIcon,
  TemplateIcon,
  WebhookIcon,
} from './icons';
import { Landing } from './landing';
import { OrganizationSettings } from './organization-settings';
import { Select } from './select';
import { Button } from './ui';

const hasClerk = Boolean(import.meta.env.PUBLIC_CLERK_PUBLISHABLE_KEY);

export function Shell() {
  if (!hasClerk) {
    return (
      <Landing
        action={
          <p className="w-full max-w-md rounded-md border border-warn/30 bg-warn-soft p-3 text-sm text-warn">
            PUBLIC_CLERK_PUBLISHABLE_KEY가 설정되지 않아 로그인할 수 없습니다. .env에 값을 넣고 웹
            서버를 다시 시작하세요.
          </p>
        }
      />
    );
  }

  return (
    <>
      <SignedOut>
        <Landing
          headerAction={
            <SignInButton>
              <Button variant="secondary">로그인</Button>
            </SignInButton>
          }
          action={
            <SignInButton>
              <Button className="px-4 py-2.5">시작하기</Button>
            </SignInButton>
          }
        />
      </SignedOut>
      <SignedIn>
        <PerUser />
      </SignedIn>
    </>
  );
}

/** 사용자나 활성 조직이 바뀌면 캐시를 새로 만들어, 이전 데이터가 남지 않게 한다. */
function PerUser() {
  const { userId, orgId } = useAuth();

  return <Dashboard key={`${userId}:${orgId ?? 'personal'}`} />;
}

function Dashboard() {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // 4xx는 다시 불러도 같으므로 바로 보여준다.
            retry: (count, error) =>
              count < 2 && !(error instanceof ApiError && error.status < 500),
          },
        },
      }),
  );

  return (
    <QueryClientProvider client={queryClient}>
      <div className="min-h-screen md:flex">
        <Sidebar />
        <main className="min-w-0 flex-1 px-4 py-6 md:px-10 md:py-8">
          <div className="mx-auto max-w-6xl space-y-6">
            <Outlet />
          </div>
        </main>
      </div>
    </QueryClientProvider>
  );
}

const TABS = [
  { to: '/projects/$projectId', label: '개요', icon: OverviewIcon },
  { to: '/projects/$projectId/messages', label: '메시지', icon: SendIcon },
  { to: '/projects/$projectId/batches', label: '대량 발송', icon: BatchIcon },
  { to: '/projects/$projectId/campaigns', label: '캠페인', icon: CampaignIcon },
  { to: '/projects/$projectId/templates', label: '템플릿', icon: TemplateIcon },
  { to: '/projects/$projectId/channels', label: '채널', icon: ChannelsIcon },
  { to: '/projects/$projectId/api-keys', label: 'API Key', icon: KeyIcon },
  { to: '/projects/$projectId/webhooks', label: 'Webhook', icon: WebhookIcon },
] as const;

const ROLES: Record<string, string> = { ADMIN: '관리자', MEMBER: '멤버' };

const navClass =
  'flex items-center gap-2.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-sm font-medium';
const navIdle = 'text-muted hover:bg-raised hover:text-ink';
const navActive = 'bg-raised text-ink';

function Sidebar() {
  const { projectId } = useParams({ strict: false });
  const navigate = useNavigate();
  const projects = useProjects();
  const me = useMe();
  const { user } = useUser();
  const { organization } = useOrganization();
  const [settings, setSettings] = useState(false);
  // 사용자 이름(없으면 이메일), 이름이 있을 때만 이메일, 그리고 조직과 역할을 보여 준다.
  const email = user?.primaryEmailAddress?.emailAddress;
  const name = user?.fullName || user?.username || undefined;
  // 팀 조직의 이름은 Clerk이 관리하고 위의 전환 버튼에 보인다. 여기서는 역할만 보여 준다.
  const role = me.data ? (ROLES[me.data.role] ?? me.data.role) : undefined;
  const orgLabel = me.data && !organization ? `${me.data.organization.name} · ${role}` : role;

  return (
    <aside className="flex flex-col gap-4 border-line bg-canvas p-4 max-md:border-b md:sticky md:top-0 md:h-screen md:w-56 md:shrink-0 md:border-r">
      <div className="flex items-center justify-between">
        <Link to="/" className="rounded-md">
          <Brand />
        </Link>
        <span className="md:hidden">
          <UserButton />
        </span>
      </div>

      {/* 조직 생성, 전환, 멤버 초대와 역할(admin/member) 변경은 Clerk 화면에서 한다. */}
      <OrganizationSwitcher
        afterCreateOrganizationUrl="/"
        afterLeaveOrganizationUrl="/"
        afterSelectOrganizationUrl="/"
        afterSelectPersonalUrl="/"
        appearance={{
          elements: {
            rootBox: { width: '100%' },
            organizationSwitcherTrigger: {
              width: '100%',
              justifyContent: 'space-between',
              border: '1px solid var(--color-line)',
              padding: '0.375rem 0.625rem',
            },
          },
        }}
      />

      <div className="block space-y-1.5">
        <span className="text-xs text-muted">프로젝트</span>
        <Select
          label="프로젝트"
          value={projectId ?? ''}
          onChange={(selected) => {
            void (selected
              ? navigate({ to: '/projects/$projectId', params: { projectId: selected } })
              : navigate({ to: '/' }));
          }}
          options={[
            { value: '', label: '선택하세요' },
            ...(projects.data?.data.map((project) => ({
              value: project.id,
              label: project.name,
            })) ?? []),
          ]}
        />
      </div>

      {/* 좁은 화면에서는 메뉴가 여러 줄로 쌓이지 않고 한 줄에서 옆으로 넘긴다. */}
      <nav
        aria-label="주 메뉴"
        className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1 md:mx-0 md:flex-col md:overflow-visible md:p-0"
      >
        {projectId &&
          TABS.map((tab) => (
            <Link
              key={tab.to}
              to={tab.to}
              params={{ projectId }}
              activeOptions={{ exact: tab.to === '/projects/$projectId' }}
              className={navClass}
              activeProps={{ className: navActive }}
              inactiveProps={{ className: navIdle }}
            >
              <tab.icon />
              {tab.label}
            </Link>
          ))}
        <Link
          to="/"
          activeOptions={{ exact: true }}
          className={navClass}
          activeProps={{ className: navActive }}
          inactiveProps={{ className: navIdle }}
        >
          <ProjectsIcon />
          모든 프로젝트
        </Link>
      </nav>

      <div className="mt-auto hidden items-center gap-3 border-t border-line pt-4 md:flex">
        <UserButton />
        {(name || email) && (
          <button
            type="button"
            title={organization ? undefined : '조직 설정'}
            disabled={Boolean(organization)}
            onClick={() => setSettings(true)}
            className="min-w-0 flex-1 rounded-md px-1 py-0.5 text-left text-sm enabled:hover:bg-raised"
          >
            <span className="block truncate font-medium" title={name ?? email}>
              {name ?? email}
            </span>
            {name && email && (
              <span className="block truncate text-xs text-muted" title={email}>
                {email}
              </span>
            )}
            {orgLabel && (
              <span className="block truncate text-xs text-muted" title={orgLabel}>
                {orgLabel}
              </span>
            )}
          </button>
        )}
      </div>
      {settings && <OrganizationSettings onClose={() => setSettings(false)} />}
    </aside>
  );
}
