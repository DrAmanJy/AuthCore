import type { HydratedDocument, InferSchemaType, Require_id } from "mongoose";
import { model, Schema, Types } from "mongoose";

const DeviceSchema = new Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 100,
    },

    userAgent: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 1000,
    },

    ip: {
      type: String,
      required: true,
      trim: true,
      maxlength: 45,
    },
  },
  {
    _id: false,
    versionKey: false,
  },
);

export const SessionSchema = new Schema(
  {
    userId: {
      type: Types.ObjectId,
      ref: "User",
      required: true,
    },
    memberId: {
      type: Types.ObjectId,
      ref: "Member",
      required: true,
    },

    organizationId: {
      type: Types.ObjectId,
      ref: "Organization",
      required: true,
    },

    device: {
      type: DeviceSchema,
      required: true,
    },

    lastUsedAt: {
      type: Date,
      required: true,
      default: Date.now,
    },

    expiresAt: {
      type: Date,
      required: true,
    },

    revokedAt: {
      type: Date,
      default: undefined,
    },

    revokedReason: {
      type: String,
      trim: true,
      minlength: 1,
      maxlength: 100,
      default: undefined,
    },
  },
  {
    timestamps: true,
    versionKey: false,
    strict: true,
  },
);

SessionSchema.index(
  {
    userId: 1,
    organizationId: 1,
    expiresAt: 1,
    _id: 1,
  },
  {
    partialFilterExpression: { revokedAt: { $exists: false } },
  },
);

SessionSchema.index(
  {
    userId: 1,
    expiresAt: 1,
    _id: 1,
  },
  {
    partialFilterExpression: { revokedAt: { $exists: false } },
  },
);

SessionSchema.index(
  {
    organizationId: 1,
  },
  {
    partialFilterExpression: { revokedAt: { $exists: false } },
  },
);

export type SessionDoc = Require_id<InferSchemaType<typeof SessionSchema>>;
export type SessionDocument = HydratedDocument<SessionDoc>;
SessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const SessionModel = model("Session", SessionSchema);

export default SessionModel;
