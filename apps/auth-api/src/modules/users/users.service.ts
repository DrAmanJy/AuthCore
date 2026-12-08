import type { QueryFilter } from "mongoose";

import type { ChangeStatus, UpdateProfile } from "@authcore/contracts";
import { logger } from "@authcore/logger";

import { DuplicateKeyError } from "../../db/database.errors.js";
import { mapDatabaseError } from "../../db/database-error.utils.js";
import type { UserDoc, UserDocument } from "../../db/models/user.model.js";
import UserModel from "../../db/models/user.model.js";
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
import type { SessionService } from "../auth/session.service.js";

export class UserService {
  constructor(private readonly sessionService: SessionService) {}

  async emailExists(email: string): Promise<boolean> {
    try {
      const count = await UserModel.countDocuments({
        deletedAt: { $exists: false },
        email: email.toLowerCase(),
      });

      return count > 0;
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  async getById(userId: UserId): Promise<User> {
    try {
      const record = await UserModel.findOne({
        _id: toObjectId(userId),
        deletedAt: { $exists: false },
      })
        .lean<UserDocument>()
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
        email: email.toLowerCase(),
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

  async getCredentials(
    criteria: { type: "id"; value: UserId } | { type: "email"; value: string },
  ): Promise<UserCredentials> {
    try {
      const filter: QueryFilter<UserDoc> = {
        deletedAt: { $exists: false },
        ...(criteria.type === "id"
          ? { _id: toObjectId(criteria.value) }
          : { email: criteria.value.toLowerCase() }),
      };

      const record = await UserModel.findOne(filter)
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

  async getAll(options?: FindManyOptions): Promise<PaginatedResult<User>> {
    try {
      const filter: QueryFilter<UserDoc> = {
        deletedAt: { $exists: false },
      };

      const limit = clampPaginationLimit(options);

      if (options?.cursor) {
        filter._id = { $gt: toObjectId(options.cursor) };
      }

      const records = await UserModel.find(filter)
        .sort({ _id: 1 })
        .limit(limit + 1)
        .lean<UserDocument[]>()
        .exec();

      return buildPaginatedResult(records, limit, record => this.toUser(record));
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  async create(data: CreateUserData): Promise<User> {
    const existingUser = await this.emailExists(data.email);

    if (existingUser) {
      logger.warn(
        {
          event: "user.create.rejected",
          reason: "email_already_exists",
        },
        "User creation rejected because email already exists",
      );

      throw new AppError(ERROR_CODES.USER_EMAIL_ALREADY_EXISTS);
    }

    let user: User;
    try {
      const created = await UserModel.create({
        ...data,
        email: data.email.toLowerCase(),
        managedBy: data.managedBy ? toObjectId(data.managedBy) : undefined,
      });

      user = this.toUser(created.toObject());
    } catch (error) {
      const mapped = mapDatabaseError(error);
      if (mapped instanceof DuplicateKeyError) {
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

  async updateProfile(userId: UserId, data: UpdateProfile): Promise<User> {
    const existing = await this.getById(userId);
    this.validateAccountStatus(existing);

    const user = await this.updateById(userId, {
      displayName: data.displayName,
    });

    if (!user) {
      throw new AppError(ERROR_CODES.INTERNAL_SERVER_ERROR);
    }

    logger.info(
      { event: "user.profile.update.success", userId: user.id },
      "User profile updated successfully",
    );
    return user;
  }

  async updateLastLoginAt(userId: UserId): Promise<User> {
    const existing = await this.getById(userId);
    this.validateAccountStatus(existing);

    const user = await this.updateById(userId, {
      lastLoginAt: new Date(),
    });

    if (!user) {
      throw new AppError(ERROR_CODES.INTERNAL_SERVER_ERROR);
    }

    return user;
  }

  async updatePassword(userId: UserId, passwordHash: string): Promise<User> {
    const existing = await this.getById(userId);
    this.validateAccountStatus(existing);

    try {
      const record = await UserModel.findOneAndUpdate(
        {
          _id: toObjectId(userId),
          deletedAt: { $exists: false },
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
    const user = await this.updateById(userId, {
      emailVerified: true,
      status: "active",
    });

    if (!user) {
      throw new AppError(ERROR_CODES.USER_NOT_FOUND);
    }

    return user;
  }

  async changeStatus(userId: UserId, data: ChangeStatus): Promise<User> {
    await this.getById(userId);

    const user = await this.updateById(userId, {
      status: data.status,
    });

    if (data.status !== "active") {
      await this.sessionService.revokeAllUserSessions(
        userId,
        undefined,
        `User status changed to ${data.status}`,
      );
    }

    if (!user) {
      throw new AppError(ERROR_CODES.INTERNAL_SERVER_ERROR);
    }

    logger.info(
      {
        event: "user.status.change.success",
        userId: user.id,
        status: user.status,
      },
      "User status successfully changed",
    );
    return user;
  }

  async softDelete(userId: UserId): Promise<User> {
    const user = await this.getById(userId);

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
      ).exec();

      if (!result) {
        throw new AppError(ERROR_CODES.INTERNAL_SERVER_ERROR);
      }
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }

    await this.sessionService.revokeAllUserSessions(userId, undefined, "User deleted");
    return user;
  }

  async delete(userId: UserId): Promise<User> {
    const user = await this.getById(userId);

    try {
      const result = await UserModel.findOneAndDelete({
        _id: toObjectId(userId),
        deletedAt: { $exists: true },
        status: "deleted",
      }).exec();

      if (!result) {
        throw new AppError(ERROR_CODES.INTERNAL_SERVER_ERROR);
      }
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw mapDatabaseError(error);
    }

    await this.sessionService.revokeAllUserSessions(userId, undefined, "User deleted");
    return user;
  }

  async deactivateUser(userId: UserId) {
    const existing = await this.getById(userId);
    this.validateAccountStatus(existing);
    await this.sessionService.revokeAllUserSessions(
      userId,
      undefined,
      "User deactivated",
    );
    return this.changeStatus(userId, { status: "deactivated" });
  }

  public validateAccountStatus(user: User | UserCredentials): void {
    if ("emailVerified" in user && !user.emailVerified) {
      throw new AppError(ERROR_CODES.USER_EMAIL_NOT_VERIFIED);
    }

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

  private async updateById(
    userId: UserId,
    data: Partial<
      Pick<UserDoc, "displayName" | "emailVerified" | "status" | "lastLoginAt">
    >,
  ): Promise<User | null> {
    try {
      const record = await UserModel.findOneAndUpdate(
        {
          _id: toObjectId(userId),
          deletedAt: { $exists: false },
        },
        { $set: data },
        { returnDocument: "after", runValidators: true },
      )
        .lean<UserDoc>()
        .exec();

      return record ? this.toUser(record) : null;
    } catch (error) {
      throw mapDatabaseError(error);
    }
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
