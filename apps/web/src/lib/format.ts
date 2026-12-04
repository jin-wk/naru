const dateTime = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });

export const formatDate = (value: string | null) =>
  value ? dateTime.format(new Date(value)) : '-';
