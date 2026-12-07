import type { ChannelType } from '@notifyhub/contracts';
import { useState } from 'react';
import type { Channel } from '../lib/types';
import { Select } from './select';
import { Field, TextField } from './ui';

export type CredentialMode = 'webhook' | 'bot';

const supportsWebhook = (type: ChannelType) => type === 'SLACK' || type === 'DISCORD';

/** 타입별 설정 입력. 값은 폼 데이터에서 readChannelSettings로 읽는다. */
export function ConfigFields({
  type,
  mode,
  config = {},
}: {
  type: ChannelType;
  mode: CredentialMode;
  config?: Channel['config'];
}) {
  switch (type) {
    case 'EMAIL':
      return <TextField label="보내는 주소" name="from" required defaultValue={config.from} />;
    case 'TELEGRAM':
      return <TextField label="기본 Chat ID (선택)" name="chatId" defaultValue={config.chatId} />;
    case 'SLACK':
      return mode === 'bot' ? (
        <TextField label="채널" name="channel" required defaultValue={config.channel} />
      ) : null;
    case 'DISCORD':
      return mode === 'bot' ? (
        <TextField label="채널 ID" name="channelId" required defaultValue={config.channelId} />
      ) : null;
  }
}

export function CredentialFields({
  type,
  mode,
  onModeChange,
}: {
  type: ChannelType;
  mode: CredentialMode;
  onModeChange: (mode: CredentialMode) => void;
}) {
  const secret = { type: 'password', required: true, autoComplete: 'off' } as const;

  return (
    <>
      {supportsWebhook(type) && (
        <Field label="연결 방식">
          <Select
            value={mode}
            onChange={(next) => onModeChange(next as CredentialMode)}
            options={[
              { value: 'webhook', label: 'Webhook URL' },
              { value: 'bot', label: 'Bot Token' },
            ]}
          />
        </Field>
      )}
      {type === 'EMAIL' && <TextField label="Resend API Key" name="apiKey" {...secret} />}
      {type === 'TELEGRAM' && <TextField label="Bot Token" name="botToken" {...secret} />}
      {supportsWebhook(type) &&
        (mode === 'webhook' ? (
          <TextField key="webhookUrl" label="Webhook URL" name="webhookUrl" {...secret} />
        ) : (
          <TextField key="botToken" label="Bot Token" name="botToken" {...secret} />
        ))}
    </>
  );
}

export function useCredentialMode(initial: CredentialMode = 'webhook') {
  return useState<CredentialMode>(initial);
}

const pick = (data: FormData, names: string[]) =>
  Object.fromEntries(
    names.flatMap((name) => {
      const value = String(data.get(name) ?? '').trim();

      return value ? [[name, value]] : [];
    }),
  );

export function readChannelSettings(data: FormData) {
  return {
    config: pick(data, ['from', 'chatId', 'channel', 'channelId']),
    credentials: pick(data, ['apiKey', 'botToken', 'webhookUrl']),
  };
}
