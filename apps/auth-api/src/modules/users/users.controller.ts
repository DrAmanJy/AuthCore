import type { Request, Response } from "express";

import type { UserId } from "../../types/index.js";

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
    this.getById = this.getById.bind(this);
    this.getMe = this.getMe.bind(this);
    this.updateProfile = this.updateProfile.bind(this);
    this.listUsers = this.listUsers.bind(this);
  }

  // for admin routes
  async getById(req: Request<{ userId: UserId }>, res: Response) {
    const { userId } = req.params;
    const user = await this.userService.getById(userId);

    sendSuccess(res, user, "User successfully retrieved");
  }

  async getMe(req: Request, res: Response) {
    const { sub } = getAuthToken(req);

    const user = await this.userService.getById(sub);

    sendSuccess(res, user, "Authenticated user successfully retrieved");
  }

  async updateProfile(req: UserRequest<UpdateProfile>, res: Response) {
    const { sub } = getAuthToken(req);
    const { displayName } = req.body;
    const user = await this.userService.updateProfile(sub, displayName);
    sendSuccess(res, user, "User profile successfully updated");
  }

  // for admin routes
  async listUsers(req: Request, res: Response) {
    const options = getPaginationOptions(req.query);
    const users = await this.userService.list(options);
    sendPaginated(res, users, "Users successfully retrieved");
  }
}
