import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { PlusIcon } from '../components/icons';
import { Quickstart } from '../components/quickstart';
import {
  Badge,
  Button,
  EmptyState,
  ErrorMessage,
  PageHeader,
  Panel,
  QueryState,
  Surface,
  TextField,
} from '../components/ui';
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
  const [issuing, setIssuing] = useState(false);

  const create = useMutation({
    mutationFn: (body: { name: string; expiresAt?: string }) =>
      api<ApiKey & { key: string }>(path, { method: 'POST', body }),
    // 원문 키는 이 화면을 벗어나면 다시 볼 수 없으므로 캐시에 남기지 않는다.
    gcTime: 0,
    onSuccess: async () => {
      setIssuing(false);
      await refresh();
    },
  });

  const revoke = useMutation({
    mutationFn: (id: string) => api<void>(`${path}/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });

  const issueButton = (
    <Button
      onClick={() => {
        create.reset();
        setIssuing(true);
      }}
    >
      <PlusIcon />키 발급
    </Button>
  );

  return (
    <>
      <PageHeader
        title="API Key"
        description="서버에서 POST /v1/messages를 호출할 때 쓰는 인증 키입니다."
        action={issueButton}
      />

      {create.data && <IssuedKey value={create.data.key} onClose={() => create.reset()} />}
      <ErrorMessage error={revoke.error} />

      <Surface>
        <QueryState
          query={apiKeys}
          empty={
            <EmptyState
              title="발급한 키가 없습니다"
              description="키를 발급하면 내 서버에서 이 프로젝트로 메시지를 보낼 수 있습니다."
              action={issueButton}
            />
          }
        >
          <table className="data-table">
            <thead>
              <tr>
                <th>이름</th>
                <th>Prefix</th>
                <th>상태</th>
                <th>마지막 사용</th>
                <th>만료</th>
                <th>
                  <span className="sr-only">작업</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {apiKeys.data?.data.map((apiKey) => (
                <tr key={apiKey.id}>
                  <td className="font-semibold">{apiKey.name}</td>
                  <td className="font-mono text-xs">{apiKey.prefix}</td>
                  <td>
                    <KeyStatus apiKey={apiKey} />
                  </td>
                  <td className="whitespace-nowrap text-muted">{formatDate(apiKey.lastUsedAt)}</td>
                  <td className="whitespace-nowrap text-muted">{formatDate(apiKey.expiresAt)}</td>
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
      </Surface>

      <Quickstart projectId={projectId} />

      {issuing && (
        <Panel title="API Key 발급" onClose={() => setIssuing(false)}>
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              const expiresAt = String(data.get('expiresAt'));

              create.mutate({
                name: String(data.get('name')),
                expiresAt: expiresAt ? new Date(expiresAt).toISOString() : undefined,
              });
            }}
          >
            <TextField label="이름" name="name" required maxLength={100} />
            <TextField label="만료 (선택)" name="expiresAt" type="datetime-local" />
            <ErrorMessage error={create.error} />
            <Button type="submit" disabled={create.isPending}>
              키 발급
            </Button>
          </form>
        </Panel>
      )}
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
    <div className="space-y-3 rounded-xl border border-warn/30 bg-warn-soft p-4 text-sm">
      <p className="font-semibold text-warn">
        이 키는 지금만 볼 수 있습니다. 안전한 곳에 복사해 두세요.
      </p>
      <code className="block break-all rounded-md bg-surface p-3">{value}</code>
      <div className="flex gap-2">
        <Button onClick={() => void navigator.clipboard.writeText(value)}>복사</Button>
        <Button variant="secondary" onClick={onClose}>
          닫기
        </Button>
      </div>
    </div>
  );
}
