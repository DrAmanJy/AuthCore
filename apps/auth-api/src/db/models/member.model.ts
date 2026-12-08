import type { HydratedDocument, InferSchemaType, Require_id } from "mongoose";
import { model, Schema } from "mongoose";

export const MEMBER_STATUSES = [
  "invited",
  "active",
  "suspended",
  "removed",
  "left",
] as const;

export type MemberStatus = (typeof MEMBER_STATUSES)[number];

const MemberSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },

    userId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },

    roleId: {
      type: Schema.Types.ObjectId,
      ref: "Role",
      required: true,
    },

    status: {
      type: String,
      enum: MEMBER_STATUSES,
      required: true,
      default: "invited",
    },

    invitedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      immutable: true,
    },

    isOwner: {
      type: Boolean,
      default: false,
      required: false,
    },

    joinedAt: {
      type: Date,
      default: undefined,
    },

    deletedAt: {
      type: Date,
      default: undefined,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

export type MemberDoc = Require_id<InferSchemaType<typeof MemberSchema>>;
export type MemberDocument = HydratedDocument<MemberDoc>;

MemberSchema.index(
  { organizationId: 1, userId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      deletedAt: { $exists: false },
    },
  },
);

MemberSchema.index({
  organizationId: 1,
  status: 1,
});

export const MemberModel = model("Member", MemberSchema);

export default MemberModel;
