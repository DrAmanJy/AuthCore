import type { HydratedDocument, InferSchemaType, Require_id } from "mongoose";
import { model, Schema } from "mongoose";

export const TARGET_TYPES = ["user", "email"] as const;

export type TargetType = (typeof TARGET_TYPES)[number];

export const INVITATION_STATUS = [
  "pending",
  "accepted",
  "rejected",
  "revoked",
  "expired",
] as const;

export type InvitationStatus = (typeof INVITATION_STATUS)[number];

type InvitationValidationContext = {
  targetType: TargetType;
};

const InvitationSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
    },

    roleId: {
      type: Schema.Types.ObjectId,
      ref: "Role",
      required: true,
    },

    targetType: {
      type: String,
      enum: TARGET_TYPES,
      required: true,
    },

    targetUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: function (this: InvitationValidationContext) {
        return this.targetType === "user";
      },
    },

    targetEmail: {
      type: String,
      trim: true,
      lowercase: true,
      required: function (this: InvitationValidationContext) {
        return this.targetType === "email";
      },
    },

    invitedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    tokenHash: {
      type: String,
      required: true,
      trim: true,
      select: false,
    },

    status: {
      type: String,
      enum: INVITATION_STATUS,
      required: true,
      default: "pending",
    },

    actionAt: Date,

    actionBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },

    expiresAt: {
      type: Date,
      required: true,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

export type InvitationDoc = Require_id<InferSchemaType<typeof InvitationSchema>>;
export type InvitationDocument = HydratedDocument<InvitationDoc>;

InvitationSchema.index({ tokenHash: 1 }, { unique: true });

InvitationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

InvitationSchema.index({
  organizationId: 1,
  status: 1,
  createdAt: -1,
});

InvitationSchema.index({
  organizationId: 1,
  targetUserId: 1,
  status: 1,
});

InvitationSchema.index({
  organizationId: 1,
  targetEmail: 1,
  status: 1,
});

export const InvitationModel = model("Invitation", InvitationSchema);

export default InvitationModel;
