import type { HydratedDocument, InferSchemaType, Require_id } from "mongoose";

import { model, Schema, Types } from "mongoose";

export const USER_STATUSES = [
  "pending",
  "active",
  "suspended",
  "inactive",
  "deactivated",
  "deleted",
] as const;

export type UserStatus = (typeof USER_STATUSES)[number];

const UserSchema = new Schema(
  {
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      match: /^\S+@\S+\.\S+$/,
    },

    passwordHash: {
      type: String,
      required: true,
      select: false,
    },

    displayName: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 50,
    },

    emailVerified: {
      type: Boolean,
      required: true,
      default: false,
    },

    status: {
      type: String,
      required: true,
      enum: USER_STATUSES,
      default: "pending",
    },

    lastLoginAt: {
      type: Date,
      default: null,
    },

    managedBy: {
      type: Types.ObjectId,
      ref: "Organization",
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

export type UserDoc = Require_id<InferSchemaType<typeof UserSchema>>;

export type UserDocument = HydratedDocument<UserDoc>;

UserSchema.index(
  { email: 1 },
  {
    unique: true,
    partialFilterExpression: {
      deletedAt: { $exists: false },
    },
  },
);

UserSchema.index({ deletedAt: 1, _id: 1 });

export const UserModel = model("User", UserSchema);

export default UserModel;
