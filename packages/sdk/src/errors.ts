/** API가 오류로 응답했다. 같은 요청을 다시 보내도 결과가 같은 4xx이거나, 재시도를 모두 쓴 5xx다. */
export class NotifyHubError extends Error {
  constructor(
    readonly status: number,
    /** API의 오류 코드. 형식을 알 수 없는 응답이면 `UNKNOWN` */
    readonly code: string,
    message: string,
    readonly details?: unknown,
    /** 지원 문의 때 알려 주면 로그를 찾을 수 있다 */
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'NotifyHubError';
  }
}

/** 응답을 받지 못했다(네트워크 오류, 시간 초과). 재시도를 모두 쓴 뒤에 던진다. */
export class NotifyHubConnectionError extends Error {
  constructor(
    message: string,
    readonly timedOut: boolean,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'NotifyHubConnectionError';
  }
}
