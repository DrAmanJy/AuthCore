import type { Request, Response } from "express";

import { asUserId } from "../../types/index.js";

import type { UpdateProfile } from "@authcore/contracts";

import type { UserService } from "./users.service.js";
import {
  getPaginationOptions,
  sendPaginated,
  sendSuccess,
} from "../../utils/response.utils.js";
import getAuthToken from "../../utils/token.js";

type UserParams = {
  userId: string;
};

type UserRequest<TBody = unknown> = Request<UserParams, unknown, TBody>;

export class UserController {
  constructor(private readonly userService: UserService) {
    this.getUserById = this.getUserById.bind(this);
    this.getAuthenticatedUser = this.getAuthenticatedUser.bind(this);
    this.updateProfile = this.updateProfile.bind(this);
    this.deleteUser = this.deleteUser.bind(this);
    this.getAllUsers = this.getAllUsers.bind(this);
    this.deactivate = this.deactivate.bind(this);
  }

  async getUserById(req: UserRequest, res: Response) {
    const user = await this.userService.getById(asUserId(req.params.userId));

    sendSuccess(res, user, "User successfully retrieved");
  }

  async getAuthenticatedUser(req: Request, res: Response) {
    const { sub } = getAuthToken(req);

    const user = await this.userService.getById(sub);
    this.userService.validateAccountStatus(user);

    sendSuccess(res, user, "Authenticated user successfully retrieved");
  }

  async updateProfile(req: UserRequest<UpdateProfile>, res: Response) {
    const { sub } = getAuthToken(req);

    const user = await this.userService.updateProfile(sub, {
      displayName: req.body.displayName,
    });
    sendSuccess(res, user, "User profile successfully updated");
  }

  async deleteUser(req: UserRequest, res: Response) {
    const { sub } = getAuthToken(req);

    const user = await this.userService.softDelete(sub);

    sendSuccess(res, user, "User successfully deleted");
  }

  async getAllUsers(req: Request, res: Response) {
    const options = getPaginationOptions(req.query);
    const users = await this.userService.getAll(options);
    sendPaginated(res, users, "Users successfully retrieved");
  }

  async deactivate(req: UserRequest, res: Response) {
    const { sub } = getAuthToken(req);
    const user = await this.userService.deactivateUser(sub);
    sendSuccess(res, user, "User successfully deactivated");
  }
}
