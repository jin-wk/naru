import { z } from 'zod';

export const WEBHOOK_EVENT_TYPES = ['delivery.sent', 'delivery.failed', 'campaign.failed'] as const;

export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number];

/** URL의 프로토콜과 주소 검사는 서버 설정에 따라 달라지므로 API에서 따로 한다. */
const url = z.url().max(2000);
const events = z
  .array(z.enum(WEBHOOK_EVENT_TYPES))
  .min(1)
  .transform((types) => [...new Set(types)]);

export const createWebhookSchema = z.object({ projectId: z.string().min(1), url, events });
export type CreateWebhookInput = z.infer<typeof createWebhookSchema>;

export const updateWebhookSchema = z
  .strictObject({ url: url.optional(), events: events.optional() })
  .refine((value) => value.url !== undefined || value.events !== undefined, {
    message: 'url or events is required',
  });
export type UpdateWebhookInput = z.infer<typeof updateWebhookSchema>;

export const listWebhooksQuerySchema = z.object({ projectId: z.string().min(1) });

export const listWebhookEventsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().min(1).optional(),
});
export type ListWebhookEventsQuery = z.infer<typeof listWebhookEventsQuerySchema>;
