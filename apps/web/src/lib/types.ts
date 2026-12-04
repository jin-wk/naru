// API 응답 형태. 날짜는 JSON이라 문자열이다.
import type { ChannelType } from '@notifyhub/contracts';

export interface List<T> {
  data: T[];
}

export interface Me {
  userId: string;
  role: string;
  organization: { id: string; name: string };
}

export interface Project {
  id: string;
  name: string;
  createdAt: string;
}

export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface Channel {
  id: string;
  projectId: string;
  type: ChannelType;
  name: string;
  config: { from?: string; channel?: string; channelId?: string; chatId?: string };
  maxAttempts: number;
  enabled: boolean;
  createdAt: string;
}
