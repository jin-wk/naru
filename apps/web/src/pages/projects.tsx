import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Button, Card, ErrorMessage, QueryState, TextField } from '../components/ui';
import { useApi } from '../lib/api';
import { formatDate } from '../lib/format';
import { queryKeys, useProjects } from '../lib/queries';
import type { Project } from '../lib/types';

export function ProjectsPage() {
  const api = useApi();
  const client = useQueryClient();
  const navigate = useNavigate();
  const projects = useProjects();

  const create = useMutation({
    mutationFn: (name: string) => api<Project>('/v1/projects', { method: 'POST', body: { name } }),
    onSuccess: async (project) => {
      await client.invalidateQueries({ queryKey: queryKeys.projects });
      await navigate({ to: '/projects/$projectId/channels', params: { projectId: project.id } });
    },
  });

  return (
    <>
      <Card title="새 프로젝트">
        <form
          className="flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            create.mutate(String(new FormData(event.currentTarget).get('name')));
          }}
        >
          <div className="flex-1">
            <TextField label="이름" name="name" required maxLength={100} />
          </div>
          <Button type="submit" disabled={create.isPending}>
            만들기
          </Button>
        </form>
        <ErrorMessage error={create.error} />
      </Card>

      <Card title="프로젝트">
        <QueryState query={projects} empty="아직 프로젝트가 없습니다.">
          <ul className="divide-y divide-slate-100">
            {projects.data?.data.map((project) => (
              <li key={project.id} className="flex justify-between py-2">
                <Link
                  to="/projects/$projectId/channels"
                  params={{ projectId: project.id }}
                  className="font-medium hover:underline"
                >
                  {project.name}
                </Link>
                <span className="text-sm text-slate-500">{formatDate(project.createdAt)}</span>
              </li>
            ))}
          </ul>
        </QueryState>
      </Card>
    </>
  );
}
