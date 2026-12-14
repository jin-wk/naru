import type { ReactNode } from 'react';
import { useMe } from '../lib/queries';

/** 관리자가 아니면 조작 버튼을 숨긴다. 실제 권한 검사는 API(RolesGuard)가 한다. */
export function AdminOnly({ children }: { children: ReactNode }) {
  return useMe().data?.role === 'ADMIN' ? children : null;
}
