import { createRootRoute, createRoute } from '@tanstack/react-router';
import { Shell } from './components/shell';
import { ApiKeysPage } from './pages/api-keys';
import { ChannelsPage } from './pages/channels';
import { ProjectsPage } from './pages/projects';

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

export const routeTree = rootRoute.addChildren([projectsRoute, channelsRoute, apiKeysRoute]);
