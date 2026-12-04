import { SignedIn, SignedOut, SignInButton, UserButton, useAuth } from '@clerk/clerk-react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, Outlet, useNavigate, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { ApiError } from '../lib/api';
import { useMe, useProjects } from '../lib/queries';
import { Button, controlClass } from './ui';

const hasClerk = Boolean(import.meta.env.PUBLIC_CLERK_PUBLISHABLE_KEY);

export function Shell() {
  if (!hasClerk) {
    return (
      <Centered>PUBLIC_CLERK_PUBLISHABLE_KEY가 설정되지 않아 대시보드를 쓸 수 없습니다.</Centered>
    );
  }

  return (
    <>
      <SignedOut>
        <Centered>
          <h1 className="text-2xl font-bold">NotifyHub</h1>
          <SignInButton>
            <Button>로그인</Button>
          </SignInButton>
        </Centered>
      </SignedOut>
      <SignedIn>
        <PerUser />
      </SignedIn>
    </>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4">{children}</main>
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
      <Header />
      <main className="mx-auto max-w-5xl space-y-4 p-4">
        <Outlet />
      </main>
    </QueryClientProvider>
  );
}

const TABS = [
  { to: '/projects/$projectId/messages', label: '메시지' },
  { to: '/projects/$projectId/channels', label: '채널' },
  { to: '/projects/$projectId/templates', label: '템플릿' },
  { to: '/projects/$projectId/api-keys', label: 'API Key' },
] as const;

function Header() {
  const { projectId } = useParams({ strict: false });
  const navigate = useNavigate();
  const projects = useProjects();
  const me = useMe();

  return (
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-4 px-4 py-3">
        <Link to="/" className="font-bold">
          NotifyHub
        </Link>
        <select
          aria-label="프로젝트"
          className={`${controlClass} max-w-56`}
          value={projectId ?? ''}
          onChange={(event) => {
            const selected = event.target.value;

            void (selected
              ? navigate({ to: '/projects/$projectId/channels', params: { projectId: selected } })
              : navigate({ to: '/' }));
          }}
        >
          <option value="">프로젝트 선택</option>
          {projects.data?.data.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </select>
        {projectId && (
          <nav className="flex gap-3 text-sm">
            {TABS.map((tab) => (
              <Link
                key={tab.to}
                to={tab.to}
                params={{ projectId }}
                className="text-slate-500"
                activeProps={{ className: 'font-semibold text-slate-900' }}
              >
                {tab.label}
              </Link>
            ))}
          </nav>
        )}
        <div className="ml-auto flex items-center gap-3 text-sm text-slate-500">
          {me.data && `${me.data.organization.name} · ${me.data.role}`}
          <UserButton />
        </div>
      </div>
    </header>
  );
}
