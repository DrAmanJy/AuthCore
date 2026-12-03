import type { Request, Response } from "express";
import {
  getPaginationOptions,
  sendCreated,
  sendNoContent,
  sendPaginated,
  sendSuccess,
} from "../../../utils/response.utils.js";
import getAuthToken from "../../../utils/token.js";
import type { ApiKeyService } from "./api-key.service.js";
import type { ApiKeyId, OrganizationId } from "../../../types/index.js";

export class ApiKeyController {
  constructor(private readonly apiKeyService: ApiKeyService) {
    this.createApiKey = this.createApiKey.bind(this);
    this.getALlOrganizationApiKey = this.getALlOrganizationApiKey.bind(this);
    this.getApiKeyById = this.getApiKeyById.bind(this);
    this.revokeApiKey = this.revokeApiKey.bind(this);
    this.deleteApiKey = this.deleteApiKey.bind(this);
  }

  async createApiKey(
    req: Request<{ organizationId: OrganizationId }, unknown, { name: string }>,
    res: Response,
  ) {
    const { sub: actorId } = getAuthToken(req);
    const { name } = req.body;
    const { organizationId } = req.params;

    const apiKey = await this.apiKeyService.create({
      name,
      organizationId,
      actorId,
    });

    sendCreated(res, apiKey, "Api key created successfully");
  }

  async getALlOrganizationApiKey(
    req: Request<{ organizationId: OrganizationId }>,
    res: Response,
  ) {
    const { sub: actorId } = getAuthToken(req);
    const { organizationId } = req.params;
    const options = getPaginationOptions(req.query);

    const apiKeys = await this.apiKeyService.getAllOrganizationKey(
      {
        organizationId,
        actorId,
      },
      options,
    );

    sendPaginated(res, apiKeys, "All api key successfully retrieved");
  }

  async getApiKeyById(
    req: Request<
      { organizationId: OrganizationId; apiKeyId: ApiKeyId },
      unknown,
      unknown
    >,
    res: Response,
  ) {
    const { sub: actorId } = getAuthToken(req);
    const { organizationId, apiKeyId } = req.params;

    const apiKeys = await this.apiKeyService.getById({
      organizationId,
      apiKeyId,
      actorId,
    });

    sendSuccess(res, apiKeys, "Api key successfully retrieved");
  }

  async revokeApiKey(
    req: Request<{ organizationId: OrganizationId; key: string }, unknown, unknown>,
    res: Response,
  ) {
    const { sub: actorId } = getAuthToken(req);
    const { organizationId } = req.params;

    const { key } = req.params;
    await this.apiKeyService.revokeByKey({ organizationId, key, actorId });

    sendNoContent(res);
  }

  async deleteApiKey(
    req: Request<
      { organizationId: OrganizationId; apiKeyId: ApiKeyId },
      unknown,
      unknown
    >,
    res: Response,
  ) {
    const { sub: actorId } = getAuthToken(req);
    const { organizationId, apiKeyId } = req.params;

    const apiKey = await this.apiKeyService.softDeleteById({
      apiKeyId,
      organizationId,
      actorId,
    });

    sendSuccess(res, apiKey, "Api key successfully deleted");
  }
}
