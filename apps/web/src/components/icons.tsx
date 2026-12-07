import type { ChannelType } from '@notifyhub/contracts';
import type { ReactNode } from 'react';

function Icon({ children, className = 'size-4' }: { children: ReactNode; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 ${className}`}
    >
      {children}
    </svg>
  );
}

type Props = { className?: string };

export const OverviewIcon = (props: Props) => (
  <Icon {...props}>
    <path d="M4 20V11M10 20V4M16 20v-6M22 20H2" />
  </Icon>
);

/** 겹친 종이 여러 장: 여러 사람에게 한 번에 */
export const BatchIcon = (props: Props) => (
  <Icon {...props}>
    <path d="M8 7h11v13H8zM5 17V4h11" />
  </Icon>
);

/** 되풀이: 돌아오는 두 화살표 */
export const CampaignIcon = (props: Props) => (
  <Icon {...props}>
    <path d="M17 2l3 3-3 3M3 11V9a4 4 0 0 1 4-4h13M7 22l-3-3 3-3M21 13v2a4 4 0 0 1-4 4H4" />
  </Icon>
);

export const SendIcon = (props: Props) => (
  <Icon {...props}>
    <path d="M21 3 10 14M21 3l-7 18-4-7-7-4 18-7Z" />
  </Icon>
);

export const TemplateIcon = (props: Props) => (
  <Icon {...props}>
    <path d="M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h5" />
  </Icon>
);

export const ChannelsIcon = (props: Props) => (
  <Icon {...props}>
    <path d="M12 7v5M6 17v-2a3 3 0 0 1 3-3h6a3 3 0 0 1 3 3v2" />
    <circle cx="12" cy="5" r="2" />
    <circle cx="6" cy="19" r="2" />
    <circle cx="18" cy="19" r="2" />
  </Icon>
);

export const KeyIcon = (props: Props) => (
  <Icon {...props}>
    <circle cx="8" cy="15" r="4" />
    <path d="m11 12 9-9M17 6l3 3M14 9l2 2" />
  </Icon>
);

export const WebhookIcon = (props: Props) => (
  <Icon {...props}>
    <path d="M4 14v5h16v-5M12 4v11M7.5 10.5 12 15l4.5-4.5" />
  </Icon>
);

export const ProjectsIcon = (props: Props) => (
  <Icon {...props}>
    <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" />
  </Icon>
);

export const PlusIcon = (props: Props) => (
  <Icon {...props}>
    <path d="M12 5v14M5 12h14" />
  </Icon>
);

export const CloseIcon = (props: Props) => (
  <Icon {...props}>
    <path d="M6 6l12 12M18 6 6 18" />
  </Icon>
);

export const BackIcon = (props: Props) => (
  <Icon {...props}>
    <path d="m14 6-6 6 6 6" />
  </Icon>
);

export const NextIcon = (props: Props) => (
  <Icon {...props}>
    <path d="m10 6 6 6-6 6" />
  </Icon>
);

export const CalendarIcon = (props: Props) => (
  <Icon {...props}>
    <path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4" />
  </Icon>
);

const CHANNEL_PATHS: Record<ChannelType, ReactNode> = {
  EMAIL: <path d="M3 6h18v12H3zM3 7l9 7 9-7" />,
  SLACK: <path d="M9 4 7 20M17 4l-2 16M4 9h16M3 15h16" />,
  DISCORD: <path d="M4 5h16v11H11l-5 4v-4H4zM9 10.5h.01M15 10.5h.01" />,
  TELEGRAM: <path d="M21 4 3 11l6 2.5M21 4l-3 16-9-6.5M21 4 9 13.5V20l3.5-4" />,
};

export const CHANNEL_NAMES: Record<ChannelType, string> = {
  EMAIL: 'Email',
  SLACK: 'Slack',
  DISCORD: 'Discord',
  TELEGRAM: 'Telegram',
};

export const ChannelIcon = ({ type, ...props }: Props & { type: ChannelType }) => (
  <Icon {...props}>{CHANNEL_PATHS[type]}</Icon>
);
