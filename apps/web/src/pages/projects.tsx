import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { AdminOnly } from '../components/admin-only';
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
import { queryKeys, useMe, useProjects } from '../lib/queries';
import type { Project } from '../lib/types';

export function ProjectsPage() {
  const projects = useProjects();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Project | null>(null);
  const [removing, setRemoving] = useState<Project | null>(null);
  const role = useMe().data?.role;
  const manageable = role === 'ADMIN';
  const newButton = (
    <AdminOnly>
      <Button onClick={() => setCreating(true)}>
        <PlusIcon />새 프로젝트
      </Button>
    </AdminOnly>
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
                {manageable && (
                  <th>
                    <span className="sr-only">작업</span>
                  </th>
                )}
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
                  {manageable && (
                    <td className="whitespace-nowrap text-right">
                      <Button variant="ghost" onClick={() => setEditing(project)}>
                        수정
                      </Button>
                      <Button variant="danger" onClick={() => setRemoving(project)}>
                        삭제
                      </Button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </QueryState>
      </Surface>

      {creating && <CreateProject onClose={() => setCreating(false)} />}
      {editing && <RenameProject project={editing} onClose={() => setEditing(null)} />}
      {removing && <RemoveProject project={removing} onClose={() => setRemoving(null)} />}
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

function RenameProject({ project, onClose }: { project: Project; onClose: () => void }) {
  const api = useApi();
  const client = useQueryClient();

  const rename = useMutation({
    mutationFn: (name: string) =>
      api<Project>(`/v1/projects/${project.id}`, { method: 'PATCH', body: { name } }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: queryKeys.projects });
      onClose();
    },
  });

  return (
    <Modal title="프로젝트 수정" onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          rename.mutate(String(new FormData(event.currentTarget).get('name')));
        }}
      >
        <TextField label="이름" name="name" required maxLength={100} defaultValue={project.name} />
        <ErrorMessage error={rename.error} />
        <Button type="submit" disabled={rename.isPending}>
          저장
        </Button>
      </form>
    </Modal>
  );
}

function RemoveProject({ project, onClose }: { project: Project; onClose: () => void }) {
  const api = useApi();
  const client = useQueryClient();

  const remove = useMutation({
    mutationFn: () => api<void>(`/v1/projects/${project.id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: queryKeys.projects });
      onClose();
    },
  });

  return (
    <Modal title="프로젝트 삭제" onClose={onClose}>
      <p className="break-words text-sm">
        <strong>{project.name}</strong> 프로젝트를 삭제합니다. 되돌릴 수 없습니다.
      </p>
      <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
        <li>API Key가 모두 폐기되어 이 키를 쓰는 연동은 바로 실패합니다.</li>
        <li>채널, 캠페인, Webhook이 중지됩니다. 대기·예약 중인 발송은 보내지 않습니다.</li>
        <li>발송 이력은 보관되지만 대시보드에서는 볼 수 없습니다.</li>
      </ul>
      <ErrorMessage error={remove.error} />
      <div className="flex flex-wrap gap-2">
        <Button
          variant="danger"
          className="border border-bad/40"
          disabled={remove.isPending}
          onClick={() => remove.mutate()}
        >
          삭제하기
        </Button>
        <Button variant="secondary" onClick={onClose}>
          돌아가기
        </Button>
      </div>
    </Modal>
  );
}
