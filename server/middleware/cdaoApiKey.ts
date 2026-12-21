import { createHash, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { env } from "../config/env.js";
import { AppError } from "../lib/errors.js";

const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Authenticates the CDAO gateway by its dedicated API key, never a user session.
 * The server stores only the key's sha256 (CDAO_API_KEY_HASH), compared in constant time.
 */
export function requireCdaoApiKey(req: Request, _res: Response, next: NextFunction): void {
  const expectedHash = env.cdaoApiKeyHash();
  if (!SHA256_HEX.test(expectedHash)) {
    next(new AppError("CDAO API is not configured", 503));
    return;
  }

  const header = req.headers.authorization ?? "";
  const key = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  if (!key) {
    next(new AppError("API key required", 401));
    return;
  }

  const presentedHash = createHash("sha256").update(key).digest();
  if (!timingSafeEqual(presentedHash, Buffer.from(expectedHash, "hex"))) {
    next(new AppError("Invalid API key", 401));
    return;
  }
  next();
}
