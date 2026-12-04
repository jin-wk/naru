import { SignedIn, SignedOut, SignInButton, UserButton, useAuth } from '@clerk/clerk-react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, Outlet, useNavigate, useParams } from '@tanstack/react-router';
import { type ReactNode, useState } from 'react';
import { ApiError } from '../lib/api';
import { useMe, useProjects } from '../lib/queries';
import { ChannelsIcon, KeyIcon, OverviewIcon, ProjectsIcon, SendIcon, TemplateIcon } from './icons';
import { Button } from './ui';

const hasClerk = Boolean(import.meta.env.PUBLIC_CLERK_PUBLISHABLE_KEY);

export function Shell() {
  if (!hasClerk) {
    return (
      <Entrance>
        <p className="text-sm text-muted">
          PUBLIC_CLERK_PUBLISHABLE_KEY가 설정되지 않아 대시보드를 쓸 수 없습니다. .env에 값을 넣고
          웹 서버를 다시 시작하세요.
        </p>
      </Entrance>
    );
  }

  return (
    <>
      <SignedOut>
        <Entrance>
          <SignInButton>
            <Button className="w-full">로그인</Button>
          </SignInButton>
        </Entrance>
      </SignedOut>
      <SignedIn>
        <PerUser />
      </SignedIn>
    </>
  );
}

function Brand() {
  return (
    <span className="flex items-center gap-2 text-lg font-bold tracking-tight">
      <span className="grid size-7 place-items-center rounded-md bg-accent text-canvas">
        <ChannelsIcon />
      </span>
      NotifyHub
    </span>
  );
}

function Entrance({ children }: { children: ReactNode }) {
  return (
    <main className="grid min-h-screen place-items-center p-6">
      <div className="w-full max-w-sm space-y-5 rounded-xl border border-line bg-surface p-8">
        <Brand />
        <h1 className="text-xl font-semibold">
          Email, Slack, Discord, Telegram 알림을 한곳에서 보내고 확인하세요.
        </h1>
        {children}
      </div>
    </main>
  );
}

/** 사용자가 바뀌면 캐시를 새로 만들어, 이전 사용자의 데이터가 남지 않게 한다. */
function PerUser() {
  const { userId } = useAuth();

  return <Dashboard key={userId} />;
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
  { to: '/projects/$projectId/templates', label: '템플릿', icon: TemplateIcon },
  { to: '/projects/$projectId/channels', label: '채널', icon: ChannelsIcon },
  { to: '/projects/$projectId/api-keys', label: 'API Key', icon: KeyIcon },
] as const;

const ROLES: Record<string, string> = {
  OWNER: '소유자',
  ADMIN: '관리자',
  MEMBER: '멤버',
  VIEWER: '뷰어',
};

const navClass =
  'flex items-center gap-2.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-sm font-medium';
const navIdle = 'text-muted hover:bg-raised hover:text-ink';
const navActive = 'bg-raised text-ink';

function Sidebar() {
  const { projectId } = useParams({ strict: false });
  const navigate = useNavigate();
  const projects = useProjects();
  const me = useMe();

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

      <label className="block space-y-1.5">
        <span className="text-xs text-muted">프로젝트</span>
        <select
          className="w-full rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm"
          value={projectId ?? ''}
          onChange={(event) => {
            const selected = event.target.value;

            void (selected
              ? navigate({ to: '/projects/$projectId', params: { projectId: selected } })
              : navigate({ to: '/' }));
          }}
        >
          <option value="">선택하세요</option>
          {projects.data?.data.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </select>
      </label>

      <nav aria-label="주 메뉴" className="flex flex-wrap gap-1 md:flex-col md:flex-nowrap">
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
        {me.data && (
          <div className="min-w-0 text-sm">
            <p className="truncate font-medium">{me.data.organization.name}</p>
            <p className="text-xs text-muted">{ROLES[me.data.role] ?? me.data.role}</p>
          </div>
        )}
      </div>
    </aside>
  );
}
