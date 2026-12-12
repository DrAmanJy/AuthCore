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
import { hashString } from "../../utils/hashString.js";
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

  async consumeEmailVerificationToken(token: string): Promise<VerificationToken> {
    return this.consumeToken(token, "EMAIL_VERIFICATION");
  }

  async consumePasswordResetToken(token: string): Promise<VerificationToken> {
    return this.consumeToken(token, "PASSWORD_RESET");
  }

  async getTokenSubject(
    token: string,
    type: VerificationTokenType,
  ): Promise<{ tokenId: VerificationTokenId; userId: UserId; expiresAt: Date }> {
    const tokenHashes = this.getLookupTokenHashes(token);
    const tokenHashFilter: string | { $in: string[] } = tokenHashes[1]
      ? { $in: tokenHashes }
      : tokenHashes[0];
    const now = new Date();

    let record: MongoVerificationToken | null;
    try {
      record = await VerificationTokenModel.findOne({ tokenHash: tokenHashFilter })
        .lean<MongoVerificationToken>()
        .exec();
    } catch (error) {
      throw mapDatabaseError(error);
    }

    if (record?.type !== type) {
      throw new AppError(ERROR_CODES.AUTH_VERIFICATION_TOKEN_INVALID);
    }

    if (record.usedAt) {
      throw new AppError(ERROR_CODES.AUTH_VERIFICATION_TOKEN_USED);
    }

    if (record.expiresAt <= now) {
      throw new AppError(ERROR_CODES.AUTH_VERIFICATION_TOKEN_EXPIRED);
    }

    return {
      tokenId: asVerificationTokenId(record._id.toString()),
      userId: asUserId(record.userId.toString()),
      expiresAt: record.expiresAt,
    };
  }

  async revokeAllForUser(userId: UserId, type: VerificationTokenType): Promise<number> {
    try {
      const result = await VerificationTokenModel.updateMany(
        {
          userId: toObjectId(userId),
          type,
          usedAt: { $exists: false },
        },
        {
          $set: { usedAt: new Date() },
        },
      ).exec();

      return result.modifiedCount;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async releaseConsumedToken(tokenId: VerificationTokenId): Promise<void> {
    try {
      await VerificationTokenModel.updateOne(
        {
          _id: toObjectId(tokenId),
          expiresAt: { $gt: new Date() },
        },
        {
          $unset: { usedAt: "" },
        },
      ).exec();
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  private async consumeToken(
    token: string,
    type: VerificationTokenType,
  ): Promise<VerificationToken> {
    const tokenHashes = this.getLookupTokenHashes(token);
    const tokenHashFilter: string | { $in: string[] } = tokenHashes[1]
      ? { $in: tokenHashes }
      : tokenHashes[0];
    const now = new Date();

    let record: MongoVerificationToken | null;
    try {
      record = await VerificationTokenModel.findOneAndUpdate(
        {
          tokenHash: tokenHashFilter,
          type,
          usedAt: { $exists: false },
          expiresAt: { $gt: now },
        },
        {
          $set: { usedAt: now },
        },
        {
          returnDocument: "after",
        },
      )
        .lean<MongoVerificationToken>()
        .exec();
    } catch (error) {
      throw mapDatabaseError(error);
    }

    if (record) {
      return this.toVerificationToken(record);
    }

    let existing: MongoVerificationToken | null;
    try {
      existing = await VerificationTokenModel.findOne({ tokenHash: tokenHashFilter })
        .lean<MongoVerificationToken>()
        .exec();
    } catch (error) {
      throw mapDatabaseError(error);
    }

    if (existing?.type !== type) {
      throw new AppError(ERROR_CODES.AUTH_VERIFICATION_TOKEN_INVALID);
    }

    if (existing.usedAt) {
      throw new AppError(ERROR_CODES.AUTH_VERIFICATION_TOKEN_USED);
    }

    throw new AppError(ERROR_CODES.AUTH_VERIFICATION_TOKEN_EXPIRED);
  }

  private async createToken(data: CreateRecoveryTokenData): Promise<RecoveryTokenResult> {
    const token = this.generateToken();
    const tokenHash = this.hashToken(token);

    try {
      await this.revokeAllForUser(data.userId, data.type);

      await VerificationTokenModel.create({
        userId: toObjectId(data.userId),
        type: data.type,
        tokenHash,
        expiresAt: data.expiresAt,
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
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
    return asVerificationTokenHash(hashString(token));
  }

  private getLookupTokenHashes(token: string): [string] | [string, string] {
    const hmacHash = this.hashToken(token);
    const legacySha256Hash = createHash("sha256").update(token).digest("hex");

    return hmacHash === legacySha256Hash ? [hmacHash] : [hmacHash, legacySha256Hash];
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
