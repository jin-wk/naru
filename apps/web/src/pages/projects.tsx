import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { PlusIcon } from '../components/icons';
import {
  Button,
  EmptyState,
  ErrorMessage,
  Modal,
  PageHeader,
  QueryState,
  Surface,
  TextField,
} from '../components/ui';
import { useApi } from '../lib/api';
import { formatDate } from '../lib/format';
import { queryKeys, useProjects } from '../lib/queries';
import type { Project } from '../lib/types';

export function ProjectsPage() {
  const projects = useProjects();
  const [creating, setCreating] = useState(false);
  const newButton = (
    <Button onClick={() => setCreating(true)}>
      <PlusIcon />새 프로젝트
    </Button>
  );

  return (
    <>
      <PageHeader
        title="프로젝트"
        description="채널, 템플릿, API Key, 발송 이력은 프로젝트별로 나뉩니다."
        action={newButton}
      />

      <Surface>
        <QueryState
          query={projects}
          empty={
            <EmptyState
              title="아직 프로젝트가 없습니다"
              description="서비스나 환경마다 하나씩 만들면 발송 이력을 따로 볼 수 있습니다."
              action={newButton}
            />
          }
        >
          <table className="data-table">
            <thead>
              <tr>
                <th>이름</th>
                <th>생성</th>
              </tr>
            </thead>
            <tbody>
              {projects.data?.data.map((project) => (
                <tr key={project.id}>
                  <td>
                    <Link
                      to="/projects/$projectId"
                      params={{ projectId: project.id }}
                      className="font-semibold hover:underline"
                    >
                      {project.name}
                    </Link>
                  </td>
                  <td className="whitespace-nowrap text-muted">{formatDate(project.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </QueryState>
      </Surface>

      {creating && <CreateProject onClose={() => setCreating(false)} />}
    </>
  );
}

function CreateProject({ onClose }: { onClose: () => void }) {
  const api = useApi();
  const client = useQueryClient();
  const navigate = useNavigate();

  const create = useMutation({
    mutationFn: (name: string) => api<Project>('/v1/projects', { method: 'POST', body: { name } }),
    onSuccess: async (project) => {
      await client.invalidateQueries({ queryKey: queryKeys.projects });
      // 개요 화면이 채널 추가부터 순서대로 안내한다.
      await navigate({ to: '/projects/$projectId', params: { projectId: project.id } });
    },
  });

  return (
    <Modal title="새 프로젝트" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          create.mutate(String(new FormData(event.currentTarget).get('name')));
        }}
      >
        <TextField label="이름" name="name" required maxLength={100} />
        <ErrorMessage error={create.error} />
        <Button type="submit" disabled={create.isPending}>
          프로젝트 만들기
        </Button>
      </form>
    </Modal>
  );
}
