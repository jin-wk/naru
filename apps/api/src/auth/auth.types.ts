import type { NodeRequest } from '@nestjs/platform-node';
import type { MemberRole } from '@notifyhub/database';

/** 대시보드(Clerk) 사용자가 속한 조직 컨텍스트 */
export interface TenantContext {
  userId: string;
  organizationId: string;
  memberId: string;
  role: MemberRole;
}

/** API Key로 인증된 호출자 컨텍스트 */
export interface ApiKeyContext {
  apiKeyId: string;
  organizationId: string;
  projectId: string;
}

export type AuthedRequest = NodeRequest & {
  tenant?: TenantContext;
  apiKeyAuth?: ApiKeyContext;
};
