const dateTime = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });

/** 삭제한 채널은 이름 재사용을 위해 접미사가 붙어 있다. */
export const channelLabel = (name: string) => name.replace(/ \(deleted \w+\)$/, ' (삭제됨)');

export const formatDate = (value: string | null) =>
  value ? dateTime.format(new Date(value)) : '-';

const time = new Intl.DateTimeFormat('ko-KR', { timeStyle: 'medium' });

export const formatTime = (value: string) => time.format(new Date(value));
