import type { Types } from "mongoose";
import { model, Schema } from "mongoose";

export type RefreshTokenDocument = {
  sessionId: Types.ObjectId;
  tokenHash: string;
  tokenFamilyId: string;
  parentTokenId?: Types.ObjectId;
  expiresAt: Date;
  usedAt?: Date;
  revokedAt?: Date;
  reuseDetected: boolean;
  createdAt: Date;
  updatedAt: Date;
};

const RefreshTokenSchema = new Schema<RefreshTokenDocument>(
  {
    sessionId: {
      type: Schema.Types.ObjectId,
      ref: "Session",
      required: true,
    },

    tokenHash: {
      type: String,
      required: true,
      unique: true,
    },

    tokenFamilyId: {
      type: String,
      required: true,
    },

    parentTokenId: {
      type: Schema.Types.ObjectId,
      ref: "RefreshToken",
      default: null,
    },

    expiresAt: {
      type: Date,
      required: true,
    },

    usedAt: {
      type: Date,
      default: null,
    },

    revokedAt: {
      type: Date,
      default: null,
    },

    reuseDetected: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

RefreshTokenSchema.index({ sessionId: 1, _id: -1 });
RefreshTokenSchema.index(
  { sessionId: 1 },
  { partialFilterExpression: { revokedAt: null } },
);
RefreshTokenSchema.index({ tokenFamilyId: 1, revokedAt: 1 });
RefreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const RefreshTokenModel = model<RefreshTokenDocument>(
  "RefreshToken",
  RefreshTokenSchema,
);
