import { z } from "zod";

import { displayNameSchema, emailSchema } from "../../users/schemas/user.schema.js";
import { passwordSchema } from "./auth.schema.js";

const OrganizationSchema = z.strictObject({
  frontendUrl: z.url(),
  name: z.string().trim().min(2).max(100),
  slug: z.string().trim().min(2).max(64),
});

export const registerSchema = z.strictObject({
  displayName: displayNameSchema,
  email: emailSchema,
  password: passwordSchema,
  organization: OrganizationSchema.optional(),
  InvitationToken: z.string().trim().min(1).optional(),
});
