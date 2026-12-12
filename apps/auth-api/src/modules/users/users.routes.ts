import { Router } from "express";

import { updateUserProfile } from "@authcore/contracts";

import { invitationController, userController } from "../../container.js";
import { validateAccessToken } from "../../middlewares/token.middleware.js";
import { validateBody } from "../../middlewares/validate.middleware.js";

const userRouter = Router();

userRouter.use(validateAccessToken);

// ─────────────────────────────────────────────
// Authenticated user
// ─────────────────────────────────────────────

userRouter.get("/me", userController.getMe);
userRouter.patch(
  "/profile",
  validateBody(updateUserProfile),
  userController.updateProfile,
);

userRouter.get("/invitation", invitationController.getUserInvites);
userRouter.post(
  "/:organizationId/invitation/:invitationId/accept",
  invitationController.acceptInvitation,
);
userRouter.post(
  "/:organizationId/invitation/:invitationId/reject",
  invitationController.rejectInvitation,
);

export { userRouter };
