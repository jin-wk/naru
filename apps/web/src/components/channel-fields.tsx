import type { ChannelType } from '@naru/contracts';
import { SMTP_PORTS } from '@naru/shared/smtp-ports';
import { useState } from 'react';
import type { Channel } from '../lib/types';
import { Select } from './select';
import { Field, TextField } from './ui';

/** 연결 방식. Slack·Discord는 webhook/bot, Email은 resend/smtp */
export type CredentialMode = 'webhook' | 'bot' | 'resend' | 'smtp';

export const defaultMode = (type: ChannelType): CredentialMode =>
  type === 'EMAIL' ? 'resend' : 'webhook';

export const currentMode = ({ type, config }: Channel): CredentialMode => {
  if (type === 'EMAIL') {
    return config.provider === 'smtp' ? 'smtp' : 'resend';
  }

  return (config.channel ?? config.channelId) ? 'bot' : 'webhook';
};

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
      return (
        <>
          {mode === 'smtp' && (
            <>
              {/* 방식이 없으면 Resend로 저장되므로 SMTP는 항상 함께 보낸다. */}
              <input type="hidden" name="provider" value="smtp" />
              <TextField label="SMTP 서버" name="host" required defaultValue={config.host} />
              <TextField
                label={`포트 (${SMTP_PORTS.join(', ')})`}
                name="port"
                type="number"
                required
                defaultValue={config.port ?? 587}
              />
            </>
          )}
          <TextField label="보내는 주소" name="from" required defaultValue={config.from} />
        </>
      );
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
      {type === 'EMAIL' && (
        <>
          <Field label="연결 방식">
            <Select
              value={mode}
              onChange={(next) => onModeChange(next as CredentialMode)}
              options={[
                { value: 'resend', label: 'Resend' },
                { value: 'smtp', label: 'SMTP' },
              ]}
            />
          </Field>
          {mode === 'smtp' ? (
            <>
              <TextField label="SMTP 계정" name="username" required autoComplete="off" />
              <TextField key="password" label="SMTP 비밀번호" name="password" {...secret} />
            </>
          ) : (
            <TextField key="apiKey" label="Resend API Key" name="apiKey" {...secret} />
          )}
        </>
      )}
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
    config: pick(data, ['provider', 'host', 'port', 'from', 'chatId', 'channel', 'channelId']),
    credentials: {
      ...pick(data, ['apiKey', 'botToken', 'webhookUrl', 'username']),
      // 비밀번호의 앞뒤 공백은 값의 일부일 수 있어 다듬지 않는다.
      ...(data.get('password') ? { password: String(data.get('password')) } : {}),
    },
  };
}
