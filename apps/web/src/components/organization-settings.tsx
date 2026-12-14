import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../lib/api';
import { queryKeys, useMe } from '../lib/queries';
import { Button, ErrorMessage, Modal, TextField } from './ui';

/** 개인 조직의 이름을 보고 바꾼다. 팀 조직의 이름은 Clerk에서 관리한다. */
export function OrganizationSettings({ onClose }: { onClose: () => void }) {
  const api = useApi();
  const client = useQueryClient();
  const me = useMe();
  const editable = me.data?.role === 'ADMIN';

  const save = useMutation({
    mutationFn: (name: string) =>
      api<{ id: string; name: string }>('/v1/organization', { method: 'PATCH', body: { name } }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: queryKeys.me });
      onClose();
    },
  });

  return (
    <Modal title="조직 설정" onClose={onClose}>
      {me.data && (
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate(String(new FormData(event.currentTarget).get('name')).trim());
          }}
        >
          <TextField
            label="조직 이름"
            name="name"
            defaultValue={me.data.organization.name}
            required
            maxLength={100}
            disabled={!editable}
          />
          {!editable && (
            <p className="text-xs text-muted">관리자만 조직 이름을 바꿀 수 있습니다.</p>
          )}
          <ErrorMessage error={save.error} />
          <Button type="submit" disabled={!editable || save.isPending}>
            저장
          </Button>
        </form>
      )}
    </Modal>
  );
}
