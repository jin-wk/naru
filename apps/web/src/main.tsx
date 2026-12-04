import { ClerkProvider } from '@clerk/clerk-react';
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

function App() {
  const content = <RouterProvider router={router} />;

  // 키가 없으면 Clerk 없이 렌더링 (Shell에서 안내 메시지 표시)
  return clerkKey ? <ClerkProvider publishableKey={clerkKey}>{content}</ClerkProvider> : content;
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
