/** 지금부터 ms 뒤의 시각(ISO 8601). 음수면 과거다. */
export function later(ms: number) {
  return new Date(Date.now() + ms).toISOString();
}
