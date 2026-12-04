import { createRootRoute, createRoute } from '@tanstack/react-router';
import { Shell } from './components/shell';
import { ApiKeysPage } from './pages/api-keys';
import { ChannelsPage } from './pages/channels';
import { MessageDetailPage } from './pages/message-detail';
import { MessagesPage } from './pages/messages';
import { OverviewPage } from './pages/overview';
import { ProjectsPage } from './pages/projects';
import { TemplatesPage } from './pages/templates';
import { WebhooksPage } from './pages/webhooks';

const rootRoute = createRootRoute({ component: Shell });

const projectsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: ProjectsPage,
});

const channelsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectId/channels',
  component: ChannelsPage,
});

const apiKeysRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectId/api-keys',
  component: ApiKeysPage,
});

const messagesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectId/messages',
  component: MessagesPage,
});

const messageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectId/messages/$messageId',
  component: MessageDetailPage,
});

const templatesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectId/templates',
  component: TemplatesPage,
});

const overviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectId',
  component: OverviewPage,
});

const webhooksRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectId/webhooks',
  component: WebhooksPage,
});

export const routeTree = rootRoute.addChildren([
  projectsRoute,
  overviewRoute,
  messagesRoute,
  messageRoute,
  channelsRoute,
  templatesRoute,
  apiKeysRoute,
  webhooksRoute,
]);
