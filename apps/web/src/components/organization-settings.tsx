import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useApi } from '../lib/api';
import { queryKeys, useMe } from '../lib/queries';
import { Button, ErrorMessage, Modal, TextField } from './ui';

const CAN_EDIT = ['OWNER', 'ADMIN'];

/** 조직 이름을 보고 바꾼다. 소유자와 관리자만 저장할 수 있다. */
export function OrganizationSettings({ onClose }: { onClose: () => void }) {
  const api = useApi();
  const client = useQueryClient();
  const me = useMe();
  const editable = me.data ? CAN_EDIT.includes(me.data.role) : false;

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
            <p className="text-xs text-muted">소유자와 관리자만 조직 이름을 바꿀 수 있습니다.</p>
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
