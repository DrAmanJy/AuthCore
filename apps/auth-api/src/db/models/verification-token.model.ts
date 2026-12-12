import type { Types } from "mongoose";
import { model, Schema } from "mongoose";

import type { VerificationTokenType } from "../../types/domain.types.js";
import { VERIFICATION_TOKEN_TYPES } from "../../types/domain.types.js";

export type VerificationTokenDocument = {
  userId: Types.ObjectId;
  type: VerificationTokenType;
  tokenHash: string;
  expiresAt: Date;
  usedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
};

const VerificationTokenSchema = new Schema<VerificationTokenDocument>(
  {
    userId: {
      type: Schema.Types.ObjectId,
      required: true,
      index: true,
    },

    type: {
      type: String,
      enum: VERIFICATION_TOKEN_TYPES,
      required: true,
    },

    tokenHash: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },

    expiresAt: {
      type: Date,
      required: true,
    },

    usedAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

VerificationTokenSchema.index({
  userId: 1,
  type: 1,
});
VerificationTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const VerificationTokenModel = model<VerificationTokenDocument>(
  "VerificationToken",
  VerificationTokenSchema,
);
