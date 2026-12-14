import { ClerkProvider } from '@clerk/clerk-react';
import { koKR } from '@clerk/localizations';
import { createRouter, RouterProvider } from '@tanstack/react-router';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { routeTree } from './routes';
import './styles.css';

const router = createRouter({ routeTree });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

const clerkKey = import.meta.env.PUBLIC_CLERK_PUBLISHABLE_KEY as string | undefined;

// Clerk의 기본 색은 밝은 배경용이라 어두운 화면에서 글자가 보이지 않는다. Naru 색을 넘긴다.
const clerkAppearance = {
  variables: {
    colorBackground: 'var(--color-surface)',
    colorForeground: 'var(--color-ink)',
    colorMutedForeground: 'var(--color-muted)',
    colorNeutral: 'var(--color-ink)',
    colorPrimary: 'var(--color-accent)',
    colorPrimaryForeground: 'var(--color-canvas)',
    colorInput: 'var(--color-raised)',
    colorInputForeground: 'var(--color-ink)',
  },
};

function App() {
  const content = <RouterProvider router={router} />;

  // 키가 없으면 Clerk 없이 렌더링 (Shell에서 안내 메시지 표시)
  return clerkKey ? (
    <ClerkProvider publishableKey={clerkKey} appearance={clerkAppearance} localization={koKR}>
      {content}
    </ClerkProvider>
  ) : (
    content
  );
}

const rootElement = document.getElementById('root');

if (!rootElement) {
  throw new Error('Root element not found');
}

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
