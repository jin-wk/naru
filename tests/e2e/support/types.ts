// 응답 본문은 엔드포인트마다 모양이 다르고 시나리오의 assert가 실행 중에 확인하므로 타입을 두지 않는다.
// biome-ignore lint/suspicious/noExplicitAny: 위의 이유로 응답 본문에만 허용한다.
export type Body = any;

export type Env = Record<string, string | undefined>;

export interface RequestOptions {
  /** API Key. 없으면 대시보드 사용자(가짜 Clerk 가드)로 요청한다. */
  token?: string;
  body?: unknown;
  headers?: Record<string, string>;
  method?: string;
  base?: string;
}

/** sink가 받은 요청 */
export interface SinkRequest {
  at: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}
