import { createHash, randomBytes } from "node:crypto";
import type { Types } from "mongoose";

import { config } from "@authcore/config";

import { mapDatabaseError } from "../../db/database-error.utils.js";
import { VerificationTokenModel } from "../../db/models/verification-token.model.js";
import { toObjectId } from "../../db/object-id.utils.js";
import { AppError } from "../../errors/app-error.js";
import { ERROR_CODES } from "../../errors/error-codes.js";
import {
  asUserId,
  asVerificationTokenHash,
  asVerificationTokenId,
  type UserId,
  type VerificationToken,
  type VerificationTokenId,
  type VerificationTokenType,
} from "../../types/index.js";
import { getExpiryTime } from "../../utils/time.utils.js";
import type { CreateRecoveryTokenData, RecoveryTokenResult } from "./auth.types.js";

type MongoVerificationToken = {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  type: VerificationTokenType;
  tokenHash: string;
  expiresAt: Date;
  usedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
};

export class RecoveryService {
  async createEmailVerificationToken(userId: UserId): Promise<RecoveryTokenResult> {
    return this.createToken({
      userId,
      type: "EMAIL_VERIFICATION",
      expiresAt: getExpiryTime(config.auth.emailVerificationTokenExpiry),
    });
  }

  async createPasswordResetToken(userId: UserId): Promise<RecoveryTokenResult> {
    return this.createToken({
      userId,
      type: "PASSWORD_RESET",
      expiresAt: getExpiryTime(config.auth.passwordResetTokenExpiry),
    });
  }

  async verifyEmail(token: string): Promise<VerificationToken> {
    return this.verifyToken(token, "EMAIL_VERIFICATION");
  }

  async verifyPasswordResetToken(token: string): Promise<VerificationToken> {
    return this.verifyToken(token, "PASSWORD_RESET");
  }

  async markTokenAsUsed(tokenId: VerificationTokenId): Promise<void> {
    try {
      const record = await VerificationTokenModel.findOneAndUpdate(
        {
          _id: toObjectId(tokenId),
          usedAt: { $exists: false },
        },
        {
          $set: { usedAt: new Date() },
        },
        {
          returnDocument: "after",
          runValidators: true,
        },
      )
        .lean<MongoVerificationToken>()
        .exec();

      if (!record) {
        throw new AppError(ERROR_CODES.AUTH_VERIFICATION_TOKEN_NOT_FOUND);
      }
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  private async verifyToken(
    token: string,
    type: VerificationTokenType,
  ): Promise<VerificationToken> {
    const tokenHash = this.hashToken(token);

    let record: MongoVerificationToken | null;
    try {
      record = await VerificationTokenModel.findOne({ tokenHash })
        .lean<MongoVerificationToken>()
        .exec();
    } catch (error) {
      throw mapDatabaseError(error);
    }

    if (!record) {
      throw new AppError(ERROR_CODES.AUTH_VERIFICATION_TOKEN_INVALID);
    }

    const verificationToken = this.toVerificationToken(record);

    if (verificationToken.type !== type) {
      throw new AppError(ERROR_CODES.AUTH_VERIFICATION_TOKEN_INVALID);
    }

    if (verificationToken.usedAt) {
      throw new AppError(ERROR_CODES.AUTH_VERIFICATION_TOKEN_USED);
    }

    if (verificationToken.expiresAt <= new Date()) {
      throw new AppError(ERROR_CODES.AUTH_VERIFICATION_TOKEN_EXPIRED);
    }

    return verificationToken;
  }

  private async createToken(data: CreateRecoveryTokenData): Promise<RecoveryTokenResult> {
    const token = this.generateToken();
    const tokenHash = this.hashToken(token);

    try {
      await VerificationTokenModel.create({
        userId: toObjectId(data.userId),
        type: data.type,
        tokenHash,
        expiresAt: data.expiresAt,
      });
    } catch (error) {
      throw mapDatabaseError(error);
    }

    return {
      token,
      expiresAt: data.expiresAt,
    };
  }

  private generateToken(): string {
    return randomBytes(32).toString("base64url");
  }

  private hashToken(token: string) {
    return asVerificationTokenHash(createHash("sha256").update(token).digest("hex"));
  }

  private toVerificationToken(record: MongoVerificationToken): VerificationToken {
    return {
      id: asVerificationTokenId(record._id.toString()),
      userId: asUserId(record.userId.toString()),
      type: record.type,
      tokenHash: asVerificationTokenHash(record.tokenHash),
      expiresAt: record.expiresAt,
      ...(record.usedAt && { usedAt: record.usedAt }),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }
}
