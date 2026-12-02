import { SignedIn, SignedOut, SignInButton, UserButton, useAuth } from '@clerk/clerk-react';
import { useQuery } from '@tanstack/react-query';

const API_URL = (import.meta.env.PUBLIC_API_URL as string | undefined) ?? 'http://localhost:3000';
const hasClerk = Boolean(import.meta.env.PUBLIC_CLERK_PUBLISHABLE_KEY);

function ApiHealth() {
  const { data, error } = useQuery({
    queryKey: ['health'],
    queryFn: async () => (await fetch(`${API_URL}/health`)).json() as Promise<{ status: string }>,
  });

  return <p>API health: {error ? 'error' : (data?.status ?? '...')}</p>;
}

function Me() {
  const { getToken } = useAuth();
  const { data, error } = useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      const token = await getToken();

      const res = await fetch(`${API_URL}/v1/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      return res.json() as Promise<{ userId: string }>;
    },
  });

  return <pre>{error ? String(error) : JSON.stringify(data ?? null)}</pre>;
}

export function Home() {
  return (
    <main style={{ fontFamily: 'sans-serif', padding: 24 }}>
      <h1>NotifyHub</h1>
      <ApiHealth />
      {hasClerk ? (
        <>
          <SignedOut>
            <SignInButton />
          </SignedOut>
          <SignedIn>
            <UserButton />
            <Me />
          </SignedIn>
        </>
      ) : (
        <p>PUBLIC_CLERK_PUBLISHABLE_KEY가 설정되지 않아 로그인이 비활성화되었습니다.</p>
      )}
    </main>
  );
}
