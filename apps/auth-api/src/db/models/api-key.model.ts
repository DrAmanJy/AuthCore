import type { HydratedDocument, InferSchemaType, Require_id } from "mongoose";
import { model, Schema } from "mongoose";

export const API_CLIENT_STATUSES = ["active", "revoked"] as const;

export type ApiClientStatus = (typeof API_CLIENT_STATUSES)[number];

const ApiKeySchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },

    name: {
      type: String,
      trim: true,
      minlength: 1,
      maxlength: 100,
      required: true,
    },

    keyHash: {
      type: String,
      required: true,
      select: false,
    },

    status: {
      type: String,
      enum: API_CLIENT_STATUSES,
      default: "active",
      required: true,
      index: true,
    },

    createdBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    deletedAt: {
      type: Date,
      default: undefined,
    },
    lastUsedAt: {
      type: Date,
    },
    revokedAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

export type ApiKeyDoc = Require_id<InferSchemaType<typeof ApiKeySchema>>;

export type ApiKeyDocument = HydratedDocument<ApiKeyDoc>;

ApiKeySchema.index(
  { keyHash: 1 },
  { unique: true, partialFilterExpression: { deletedAt: { $exists: false } } },
);

ApiKeySchema.index({ organizationId: 1, deletedAt: 1, _id: 1 });

export const ApiKeyModel = model("ApiKey", ApiKeySchema);
export default ApiKeyModel;
