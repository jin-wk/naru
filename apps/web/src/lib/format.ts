const dateTime = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });

/** 삭제한 채널은 이름 재사용을 위해 접미사가 붙어 있다. */
export const channelLabel = (name: string) => name.replace(/ \(deleted \w+\)$/, ' (삭제됨)');

export const formatDate = (value: string | null) =>
  value ? dateTime.format(new Date(value)) : '-';

const time = new Intl.DateTimeFormat('ko-KR', { timeStyle: 'medium' });

export const formatTime = (value: string) => time.format(new Date(value));

const relative = new Intl.RelativeTimeFormat('ko-KR', { numeric: 'auto' });

export function formatRelative(value: string | null) {
  if (!value) {
    return '-';
  }

  const seconds = Math.round((new Date(value).getTime() - Date.now()) / 1000);

  if (Math.abs(seconds) < 60) {
    return relative.format(Math.min(seconds, 0), 'second');
  }

  if (Math.abs(seconds) < 3600) {
    return relative.format(Math.round(seconds / 60), 'minute');
  }

  if (Math.abs(seconds) < 86_400) {
    return relative.format(Math.round(seconds / 3600), 'hour');
  }

  return relative.format(Math.round(seconds / 86_400), 'day');
}

/** 끝난 것 중 성공한 비율. 아직 끝난 것이 없으면 '-'. */
export function successRate({ succeeded, failed }: { succeeded: number; failed: number }) {
  const done = succeeded + failed;

  // 실패가 있는데 반올림으로 100%가 되지 않게 내림한다.
  return done === 0 ? '-' : `${Math.floor((succeeded / done) * 1000) / 10}%`;
}
