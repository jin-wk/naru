import { z } from 'zod';

const name = z.string().trim().min(1).max(100);
const subject = z.string().max(200).nullable();
const body = z.string().min(1).max(10_000);

export const createTemplateSchema = z.object({
  projectId: z.string().min(1),
  name,
  subject: subject.optional(),
  body,
});
export type CreateTemplateInput = z.infer<typeof createTemplateSchema>;

/** 변수 목록은 받지 않는다. 저장할 때 제목과 본문에서 뽑는다. */
export const updateTemplateSchema = z
  .object({ name: name.optional(), subject: subject.optional(), body: body.optional() })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: 'Nothing to update' });
export type UpdateTemplateInput = z.infer<typeof updateTemplateSchema>;

export const listTemplatesQuerySchema = z.object({ projectId: z.string().min(1) });
