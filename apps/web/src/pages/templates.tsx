import { extractVariables } from '@notifyhub/shared/template';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { PlusIcon } from '../components/icons';
import { TemplatePreview, useVariables, VariableFields } from '../components/template-fields';
import {
  Button,
  controlClass,
  EmptyState,
  ErrorMessage,
  Field,
  FormActions,
  Modal,
  PageHeader,
  QueryState,
  Surface,
  TextField,
} from '../components/ui';
import { useApi } from '../lib/api';
import { formatDate } from '../lib/format';
import { queryKeys, useTemplates } from '../lib/queries';
import type { Template } from '../lib/types';

export function TemplatesPage() {
  const { projectId } = useParams({ from: '/projects/$projectId/templates' });

  return <Templates key={projectId} projectId={projectId} />;
}

function Templates({ projectId }: { projectId: string }) {
  const api = useApi();
  const client = useQueryClient();
  const templates = useTemplates(projectId);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const editing = templates.data?.data.find((template) => template.id === editingId);
  const refresh = () => client.invalidateQueries({ queryKey: queryKeys.templates(projectId) });
  const close = () => {
    setCreating(false);
    setEditingId(null);
  };
  const newButton = (
    <Button onClick={() => setCreating(true)}>
      <PlusIcon />새 템플릿
    </Button>
  );

  const remove = useMutation({
    mutationFn: (id: string) => api<void>(`/v1/templates/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });

  return (
    <>
      <PageHeader
        title="템플릿"
        description="자주 보내는 내용을 저장하고 {{변수}} 자리만 바꿔 보냅니다."
        action={newButton}
      />
      <ErrorMessage error={remove.error} />

      <Surface>
        <QueryState
          query={templates}
          empty={
            <EmptyState
              title="아직 템플릿이 없습니다"
              description="본문에 {{name}}처럼 쓰면 보낼 때 값을 채울 수 있습니다."
              action={newButton}
            />
          }
        >
          <table className="data-table">
            <thead>
              <tr>
                <th>이름</th>
                <th>변수</th>
                <th>버전</th>
                <th>수정</th>
                <th>
                  <span className="sr-only">작업</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {templates.data?.data.map((template) => (
                <tr key={template.id}>
                  <td className="w-full max-w-0">
                    <p className="truncate font-semibold">{template.name}</p>
                    <p className="truncate text-xs text-muted">{template.body}</p>
                  </td>
                  <td className="min-w-40">
                    <div className="flex flex-wrap gap-1">
                      {template.variables.map((name) => (
                        <code key={name} className="rounded bg-canvas px-1.5 py-0.5 text-xs">
                          {name}
                        </code>
                      ))}
                    </div>
                  </td>
                  <td className="tabular-nums text-muted">v{template.version}</td>
                  <td className="whitespace-nowrap text-muted">{formatDate(template.updatedAt)}</td>
                  <td className="whitespace-nowrap text-right">
                    <Button variant="ghost" onClick={() => setEditingId(template.id)}>
                      수정
                    </Button>
                    <Button
                      variant="danger"
                      disabled={remove.isPending}
                      onClick={() => {
                        if (window.confirm(`"${template.name}" 템플릿을 삭제할까요?`)) {
                          remove.mutate(template.id);
                        }
                      }}
                    >
                      삭제
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </QueryState>
      </Surface>

      {(creating || editing) && (
        <TemplateForm
          key={editing?.id ?? 'new'}
          projectId={projectId}
          template={editing}
          onSaved={async () => {
            await refresh();
            close();
          }}
          onCancel={close}
        />
      )}
    </>
  );
}

function TemplateForm({
  projectId,
  template,
  onSaved,
  onCancel,
}: {
  projectId: string;
  template?: Template;
  onSaved: () => Promise<void>;
  onCancel: () => void;
}) {
  const api = useApi();
  const [name, setName] = useState(template?.name ?? '');
  const [subject, setSubject] = useState(template?.subject ?? '');
  const [body, setBody] = useState(template?.body ?? '');
  const [values, setValue] = useVariables();
  const variables = extractVariables(subject, body);

  const save = useMutation({
    mutationFn: () =>
      template
        ? api(`/v1/templates/${template.id}`, {
            method: 'PATCH',
            body: { name, subject: subject || null, body },
          })
        : api('/v1/templates', {
            method: 'POST',
            body: { projectId, name, subject: subject || null, body },
          }),
    onSuccess: onSaved,
  });

  return (
    <Modal size="lg" title={template ? `${template.name} 수정` : '새 템플릿'} onClose={onCancel}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <TextField
          label="이름"
          required
          maxLength={100}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <TextField
          label="제목 (선택)"
          maxLength={200}
          value={subject}
          onChange={(event) => setSubject(event.target.value)}
        />
        <Field label="본문 (변수는 {{name}} 형식)">
          <textarea
            className={controlClass}
            rows={5}
            required
            maxLength={10000}
            value={body}
            onChange={(event) => setBody(event.target.value)}
          />
        </Field>
        {variables.length > 0 && (
          <VariableFields names={variables} values={values} onChange={setValue} required={false} />
        )}
        {body && <TemplatePreview subject={subject || null} body={body} values={values} />}
        <FormActions>
          <ErrorMessage error={save.error} />
          <div className="flex gap-2">
            <Button type="submit" disabled={save.isPending}>
              {template ? '저장' : '템플릿 만들기'}
            </Button>
            <Button variant="secondary" onClick={onCancel}>
              취소
            </Button>
          </div>
        </FormActions>
      </form>
    </Modal>
  );
}
