import { Router } from "express";

import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
} from "@authcore/contracts";

import { authController } from "../../container.js";
import { validateAccessToken } from "../../middlewares/token.middleware.js";
import { validateBody } from "../../middlewares/validate.middleware.js";
import { attachDevice } from "../../middlewares/device.middleware.js";

const authRouter = Router();

// ─────────────────────────────────────────────
// Authentication
// ─────────────────────────────────────────────

authRouter.post("/register", validateBody(registerSchema), authController.register);

authRouter.post("/login", attachDevice, validateBody(loginSchema), authController.login);

authRouter.post("/refresh-token", authController.refreshAccessToken);

authRouter.post("/logout", validateAccessToken, authController.logout);

// ─────────────────────────────────────────────
// Email Verification
// ─────────────────────────────────────────────

authRouter.post("/verify-email", authController.verifyEmail);

authRouter.post("/resend-verification", authController.resendVerification);

// ─────────────────────────────────────────────
// Password Recovery
// ─────────────────────────────────────────────

authRouter.post(
  "/forgot-password",
  validateBody(forgotPasswordSchema),
  authController.forgotPassword,
);

authRouter.post(
  "/reset-password",
  validateBody(resetPasswordSchema),
  authController.resetPassword,
);

authRouter.post(
  "/change-password",
  validateAccessToken,
  validateBody(changePasswordSchema),
  authController.changePassword,
);

// ─────────────────────────────────────────────
// Sessions
// ─────────────────────────────────────────────

authRouter.get("/sessions", validateAccessToken, authController.getSessions);

authRouter.delete(
  "/sessions/others",
  validateAccessToken,
  authController.revokeOtherSessions,
);

authRouter.delete(
  "/sessions/:sessionId",
  validateAccessToken,
  authController.revokeSession,
);

authRouter.delete("/sessions", validateAccessToken, authController.revokeAllSessions);

export { authRouter };
