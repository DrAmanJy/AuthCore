import type { HydratedDocument, InferSchemaType, Require_id } from "mongoose";
import { model, Schema } from "mongoose";

export const ORGANIZATION_STATUSES = ["active", "suspended", "inactive"] as const;

export type OrganizationStatus = (typeof ORGANIZATION_STATUSES)[number];

const OrganizationSchema = new Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
    },

    slug: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      minlength: 2,
      maxlength: 64,
    },

    status: {
      type: String,
      enum: ORGANIZATION_STATUSES,
      required: true,
      default: "active",
    },

    frontendUrl: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2048,
      validate: {
        validator: (value: string) => {
          try {
            const url = new URL(value);

            return url.protocol === "http:" || url.protocol === "https:";
          } catch {
            return false;
          }
        },
        message: "redirectUrl must be a valid HTTP or HTTPS URL.",
      },
    },

    deletedAt: {
      type: Date,
      default: undefined,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      immutable: true,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

export type OrganizationDoc = Require_id<InferSchemaType<typeof OrganizationSchema>>;
export type OrganizationDocument = HydratedDocument<OrganizationDoc>;

OrganizationSchema.index(
  { slug: 1 },
  {
    unique: true,
    partialFilterExpression: {
      deletedAt: { $exists: false },
    },
  },
);

OrganizationSchema.index({ createdBy: 1 });

export const OrganizationModel = model("Organization", OrganizationSchema);
export default OrganizationModel;
