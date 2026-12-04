import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { Badge, Button, Card, ErrorMessage, QueryState, TextField } from '../components/ui';
import { useApi } from '../lib/api';
import { formatDate } from '../lib/format';
import { queryKeys, useApiKeys } from '../lib/queries';
import type { ApiKey } from '../lib/types';

export function ApiKeysPage() {
  const { projectId } = useParams({ from: '/projects/$projectId/api-keys' });

  // 프로젝트를 바꾸면 방금 발급한 키 표시가 따라오지 않도록 새로 만든다.
  return <ApiKeys key={projectId} projectId={projectId} />;
}

function ApiKeys({ projectId }: { projectId: string }) {
  const api = useApi();
  const client = useQueryClient();
  const apiKeys = useApiKeys(projectId);
  const path = `/v1/projects/${projectId}/api-keys`;
  const refresh = () => client.invalidateQueries({ queryKey: queryKeys.apiKeys(projectId) });

  const create = useMutation({
    mutationFn: (body: { name: string; expiresAt?: string }) =>
      api<ApiKey & { key: string }>(path, { method: 'POST', body }),
    // 원문 키는 이 화면을 벗어나면 다시 볼 수 없으므로 캐시에 남기지 않는다.
    gcTime: 0,
    onSuccess: refresh,
  });

  const revoke = useMutation({
    mutationFn: (id: string) => api<void>(`${path}/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });

  return (
    <>
      <Card title="API Key 발급">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const data = new FormData(form);
            const expiresAt = String(data.get('expiresAt'));

            create.mutate(
              {
                name: String(data.get('name')),
                expiresAt: expiresAt ? new Date(expiresAt).toISOString() : undefined,
              },
              { onSuccess: () => form.reset() },
            );
          }}
        >
          <div className="flex-1">
            <TextField label="이름" name="name" required maxLength={100} />
          </div>
          <TextField label="만료 (선택)" name="expiresAt" type="datetime-local" />
          <Button type="submit" disabled={create.isPending}>
            발급
          </Button>
        </form>
        <ErrorMessage error={create.error} />
        {create.data && <IssuedKey value={create.data.key} onClose={() => create.reset()} />}
      </Card>

      <Card title="API Key">
        <ErrorMessage error={revoke.error} />
        <QueryState query={apiKeys} empty="발급한 키가 없습니다.">
          <table className="w-full text-left text-sm">
            <thead className="text-slate-500">
              <tr>
                <th className="py-1">이름</th>
                <th>Prefix</th>
                <th>상태</th>
                <th>마지막 사용</th>
                <th>만료</th>
                <th />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {apiKeys.data?.data.map((apiKey) => (
                <tr key={apiKey.id}>
                  <td className="py-2">{apiKey.name}</td>
                  <td className="font-mono">{apiKey.prefix}</td>
                  <td>
                    <KeyStatus apiKey={apiKey} />
                  </td>
                  <td>{formatDate(apiKey.lastUsedAt)}</td>
                  <td>{formatDate(apiKey.expiresAt)}</td>
                  <td className="text-right">
                    {!apiKey.revokedAt && (
                      <Button
                        variant="danger"
                        disabled={revoke.isPending}
                        onClick={() => {
                          if (window.confirm(`"${apiKey.name}" 키를 폐기할까요?`)) {
                            revoke.mutate(apiKey.id);
                          }
                        }}
                      >
                        폐기
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </QueryState>
      </Card>
    </>
  );
}

function KeyStatus({ apiKey }: { apiKey: ApiKey }) {
  if (apiKey.revokedAt) {
    return <Badge tone="red">폐기됨</Badge>;
  }

  if (apiKey.expiresAt && new Date(apiKey.expiresAt) <= new Date()) {
    return <Badge>만료</Badge>;
  }

  return <Badge tone="green">사용 중</Badge>;
}

function IssuedKey({ value, onClose }: { value: string; onClose: () => void }) {
  return (
    <div className="mt-3 space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
      <p>지금만 볼 수 있습니다. 안전한 곳에 복사해 두세요.</p>
      <code className="block break-all rounded bg-white p-2">{value}</code>
      <div className="flex gap-2">
        <Button onClick={() => void navigator.clipboard.writeText(value)}>복사</Button>
        <Button variant="secondary" onClick={onClose}>
          닫기
        </Button>
      </div>
    </div>
  );
}
