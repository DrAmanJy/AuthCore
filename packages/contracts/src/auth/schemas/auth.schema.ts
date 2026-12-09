import { z } from "zod";

export const passwordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters")
  .max(128, "Password cannot exceed 128 characters");

export const tokenSchema = z
  .string()
  .trim()
  .min(1, "Token is required");

export const accessTokenClaimsSchema = z.object({
  sub: z.string().min(1),
  sid: z.string().min(1),
  orgId: z.string().min(1),
  memberId: z.string().min(1),
  jti: z.string().min(1),
  type: z.literal("access"),
  permissions: z.array(z.string()),
  isOwner: z.boolean().optional(),
  aud: z.string().min(1),
});
