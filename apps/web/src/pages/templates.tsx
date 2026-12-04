import { extractVariables } from '@notifyhub/shared/template';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { TemplatePreview, useVariables, VariableFields } from '../components/template-fields';
import {
  Button,
  Card,
  controlClass,
  ErrorMessage,
  Field,
  QueryState,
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
  // 새 템플릿을 저장하면 폼을 비운다.
  const [formKey, setFormKey] = useState(0);
  const editing = templates.data?.data.find((template) => template.id === editingId);
  const refresh = () => client.invalidateQueries({ queryKey: queryKeys.templates(projectId) });

  const remove = useMutation({
    mutationFn: (id: string) => api<void>(`/v1/templates/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });

  return (
    <>
      <TemplateForm
        key={editing?.id ?? `new-${formKey}`}
        projectId={projectId}
        template={editing}
        onSaved={async () => {
          await refresh();
          setEditingId(null);
          setFormKey((key) => key + 1);
        }}
        onCancel={() => setEditingId(null)}
      />

      <Card title="템플릿">
        <ErrorMessage error={remove.error} />
        <QueryState query={templates} empty="아직 템플릿이 없습니다.">
          <ul className="divide-y divide-slate-100">
            {templates.data?.data.map((template) => (
              <li key={template.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                <span className="font-medium">{template.name}</span>
                <span className="text-slate-400">v{template.version}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-slate-500">
                  {template.variables.join(', ')}
                </span>
                <span className="text-slate-400">{formatDate(template.updatedAt)}</span>
                <Button variant="secondary" onClick={() => setEditingId(template.id)}>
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
              </li>
            ))}
          </ul>
        </QueryState>
      </Card>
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
    <Card title={template ? `"${template.name}" 수정` : '새 템플릿'}>
      <form
        className="space-y-3"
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
        <div className="flex gap-2">
          <Button type="submit" disabled={save.isPending}>
            {template ? '저장' : '만들기'}
          </Button>
          {template && (
            <Button variant="secondary" onClick={onCancel}>
              취소
            </Button>
          )}
        </div>
      </form>
      <ErrorMessage error={save.error} />
    </Card>
  );
}
