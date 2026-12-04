import { ChannelsIcon } from './icons';

export function Brand() {
  return (
    <span className="flex items-center gap-2 text-lg font-bold tracking-tight">
      <span className="grid size-7 place-items-center rounded-md bg-accent text-canvas">
        <ChannelsIcon />
      </span>
      NotifyHub
    </span>
  );
}
