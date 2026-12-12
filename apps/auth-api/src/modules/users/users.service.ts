import type { QueryFilter } from "mongoose";

import { logger } from "@authcore/logger";

import { DuplicateKeyError } from "../../db/database.errors.js";
import { mapDatabaseError } from "../../db/database-error.utils.js";
import UserModel, { type UserDoc } from "../../db/models/user.model.js";
import { toObjectId } from "../../db/object-id.utils.js";
import { buildPaginatedResult, clampPaginationLimit } from "../../db/pagination.utils.js";
import { AppError } from "../../errors/app-error.js";
import { ERROR_CODES } from "../../errors/error-codes.js";
import {
  asOrganizationId,
  asUserId,
  type CreateUserData,
  type FindManyOptions,
  type PaginatedResult,
  type User,
  type UserCredentials,
  type UserId,
} from "../../types/index.js";
import { normalizeEmail } from "../../utils/email.js";

export type ListUsersOptions = FindManyOptions & {
  sortOrder?: "asc" | "desc";
};

export class UserService {
  async existsByEmail(email: string): Promise<boolean> {
    try {
      const exists = await UserModel.exists({
        deletedAt: { $exists: false },
        email: normalizeEmail(email),
      }).exec();

      return Boolean(exists);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async isActive(userId: UserId): Promise<boolean> {
    try {
      const exists = await UserModel.exists({
        _id: toObjectId(userId),
        deletedAt: { $exists: false },
        status: "active",
        emailVerified: true,
      }).exec();

      return Boolean(exists);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async getById(userId: UserId): Promise<User> {
    try {
      const record = await UserModel.findOne({
        _id: toObjectId(userId),
        deletedAt: { $exists: false },
      })
        .lean<UserDoc>()
        .exec();

      if (!record) {
        throw new AppError(ERROR_CODES.USER_NOT_FOUND);
      }

      return this.toUser(record);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async getByEmail(email: string): Promise<User> {
    try {
      const record = await UserModel.findOne({
        email: normalizeEmail(email),
        deletedAt: { $exists: false },
      })
        .lean<UserDoc>()
        .exec();

      if (!record) {
        throw new AppError(ERROR_CODES.USER_NOT_FOUND);
      }

      return this.toUser(record);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async getCredentialsByEmail(email: string): Promise<UserCredentials> {
    try {
      const record = await UserModel.findOne({
        deletedAt: { $exists: false },
        email: normalizeEmail(email),
      })
        .select("+passwordHash")
        .lean<UserDoc>()
        .exec();

      if (!record) {
        throw new AppError(ERROR_CODES.USER_NOT_FOUND);
      }

      return this.toUserCredentials(record);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async getCredentialsById(userId: UserId): Promise<UserCredentials> {
    try {
      const record = await UserModel.findOne({
        deletedAt: { $exists: false },
        _id: toObjectId(userId),
      })
        .select("+passwordHash")
        .lean<UserDoc>()
        .exec();

      if (!record) {
        throw new AppError(ERROR_CODES.USER_NOT_FOUND);
      }

      return this.toUserCredentials(record);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async list(options?: ListUsersOptions): Promise<PaginatedResult<User>> {
    try {
      const sortDirection = options?.sortOrder === "desc" ? -1 : 1;
      const filter: QueryFilter<UserDoc> = {
        deletedAt: { $exists: false },
      };

      const limit = clampPaginationLimit(options);

      if (options?.cursor) {
        filter._id =
          sortDirection === -1
            ? { $lt: toObjectId(options.cursor) }
            : { $gt: toObjectId(options.cursor) };
      }

      const records = await UserModel.find(filter)
        .sort({ _id: sortDirection })
        .limit(limit + 1)
        .lean<UserDoc[]>()
        .exec();

      return buildPaginatedResult(records, limit, record => this.toUser(record));
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  /**
   * Relies on the unique partial index on `email` (`deletedAt: { $exists: false }`)
   * to enforce uniqueness without an extra pre-query round-trip.
   */
  async create(data: CreateUserData): Promise<User> {
    let user: User;

    try {
      const created = await UserModel.create({
        ...data,
        email: normalizeEmail(data.email),
        managedBy: data.managedBy ? toObjectId(data.managedBy) : undefined,
      });

      user = this.toUser(created.toObject());
    } catch (error) {
      const mapped = mapDatabaseError(error);
      if (mapped instanceof DuplicateKeyError) {
        logger.warn(
          {
            event: "user.create.rejected",
            reason: "email_already_exists",
          },
          "User creation rejected because email already exists",
        );
        throw new AppError(ERROR_CODES.USER_EMAIL_ALREADY_EXISTS, { cause: error });
      }
      throw mapped;
    }

    logger.info(
      {
        event: "user.create.success",
        userId: user.id,
      },
      "User created successfully",
    );

    return user;
  }

  async updateProfile(userId: UserId, displayName: string): Promise<User> {
    try {
      const user = await UserModel.findOneAndUpdate(
        {
          _id: toObjectId(userId),
          deletedAt: { $exists: false },
          status: "active",
          emailVerified: true,
        },
        { $set: { displayName } },
        { runValidators: true, returnDocument: "after" },
      )
        .lean<UserDoc>()
        .exec();

      if (!user) {
        const existing = await UserModel.findOne({
          _id: toObjectId(userId),
          deletedAt: { $exists: false },
        })
          .lean<UserDoc>()
          .exec();

        if (!existing) {
          throw new AppError(ERROR_CODES.USER_NOT_FOUND);
        }

        this.assertAccountCanAuthenticate(this.toUserCredentials(existing));
        throw new AppError(ERROR_CODES.USER_NOT_FOUND);
      }

      logger.info(
        { event: "user.profile.update.success", userId: user._id.toString() },
        "User profile updated successfully",
      );

      return this.toUser(user);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async recordLogin(userId: UserId): Promise<void> {
    try {
      const result = await UserModel.updateOne(
        {
          _id: toObjectId(userId),
          deletedAt: { $exists: false },
          status: "active",
          emailVerified: true,
        },
        {
          $set: {
            lastLoginAt: new Date(),
          },
        },
      ).exec();

      if (result.matchedCount === 0) {
        throw new AppError(ERROR_CODES.USER_NOT_FOUND);
      }
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async updatePasswordHash(userId: UserId, passwordHash: string): Promise<User> {
    try {
      const record = await UserModel.findOneAndUpdate(
        {
          _id: toObjectId(userId),
          deletedAt: { $exists: false },
          status: "active",
          emailVerified: true,
        },
        { $set: { passwordHash } },
        { returnDocument: "after", runValidators: true },
      )
        .lean<UserDoc>()
        .exec();

      if (!record) {
        throw new AppError(ERROR_CODES.USER_PASSWORD_UPDATE_FAILED);
      }

      return this.toUser(record);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async verifyEmail(userId: UserId): Promise<User> {
    try {
      const user = await UserModel.findOneAndUpdate(
        {
          _id: toObjectId(userId),
          deletedAt: { $exists: false },
          status: "pending",
          emailVerified: false,
        },
        { $set: { emailVerified: true, status: "active" } },
        { runValidators: true, returnDocument: "after" },
      )
        .lean<UserDoc>()
        .exec();

      if (user) {
        return this.toUser(user);
      }

      const existing = await UserModel.findOne({
        _id: toObjectId(userId),
        deletedAt: { $exists: false },
      })
        .lean<UserDoc>()
        .exec();

      if (!existing) {
        throw new AppError(ERROR_CODES.USER_NOT_FOUND);
      }

      if (existing.status === "active" && existing.emailVerified) {
        return this.toUser(existing);
      }

      this.assertAccountIsActive(this.toUser(existing));
      throw new AppError(ERROR_CODES.USER_NOT_FOUND);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async softDelete(userId: UserId): Promise<User> {
    try {
      const result = await UserModel.findOneAndUpdate(
        {
          _id: toObjectId(userId),
          deletedAt: { $exists: false },
          status: { $ne: "deleted" },
        },
        {
          $set: {
            deletedAt: new Date(),
            status: "deleted",
          },
        },
        { runValidators: true, returnDocument: "after" },
      )
        .lean<UserDoc>()
        .exec();

      if (!result) {
        throw new AppError(ERROR_CODES.USER_NOT_FOUND);
      }

      return this.toUser(result);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async permanentlyDelete(userId: UserId): Promise<User> {
    try {
      const user = await UserModel.findOneAndDelete({
        _id: toObjectId(userId),
        deletedAt: { $exists: true },
        status: "deleted",
      })
        .lean<UserDoc>()
        .exec();

      if (!user) {
        throw new AppError(ERROR_CODES.USER_NOT_FOUND);
      }

      return this.toUser(user);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  async deactivate(userId: UserId): Promise<User> {
    try {
      const user = await UserModel.findOneAndUpdate(
        { _id: toObjectId(userId), status: "active", deletedAt: { $exists: false } },
        { $set: { status: "deactivated" } },
        { runValidators: true, returnDocument: "after" },
      )
        .lean<UserDoc>()
        .exec();

      if (!user) {
        throw new AppError(ERROR_CODES.USER_NOT_FOUND);
      }

      return this.toUser(user);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }
  }

  assertAccountIsActive(user: User): void {
    switch (user.status) {
      case "deactivated":
        throw new AppError(ERROR_CODES.USER_ACCOUNT_DEACTIVATED);
      case "deleted":
        throw new AppError(ERROR_CODES.USER_ACCOUNT_DELETED);
      case "inactive":
        throw new AppError(ERROR_CODES.USER_ACCOUNT_INACTIVE);
      case "pending":
        throw new AppError(ERROR_CODES.USER_ACCOUNT_PENDING);
      case "suspended":
        throw new AppError(ERROR_CODES.USER_ACCOUNT_SUSPENDED);
      case "active":
        return;
    }
  }

  assertAccountCanAuthenticate(user: UserCredentials): void {
    if (!user.emailVerified) {
      throw new AppError(ERROR_CODES.USER_EMAIL_NOT_VERIFIED);
    }

    this.assertAccountIsActive(user);
  }

  private toUser(record: UserDoc): User {
    return {
      id: asUserId(record._id.toString()),
      email: record.email,
      displayName: record.displayName,
      status: record.status,
      ...(record.lastLoginAt && {
        lastLoginAt: record.lastLoginAt,
      }),
      ...(record.managedBy && {
        managedBy: asOrganizationId(record.managedBy.toString()),
      }),
      ...(record.deletedAt && {
        deletedAt: record.deletedAt,
      }),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  private toUserCredentials(record: UserDoc): UserCredentials {
    return {
      ...this.toUser(record),
      emailVerified: record.emailVerified,
      passwordHash: record.passwordHash,
    };
  }
}
