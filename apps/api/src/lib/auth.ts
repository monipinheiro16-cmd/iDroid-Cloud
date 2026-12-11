import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import type { Request, Response, NextFunction } from "express";
import { prisma } from "./prisma.js";

export interface AuthRequest extends Request {
  userId?: string;
  userEmail?: string;
}

export function sha256(value: string) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export async function hashPassword(password: string) {
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(password: string, hash: string) {
  return bcrypt.compare(password, hash);
}

export function jwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32 || new Set(secret).size < 16) {
    throw new Error("JWT_SECRET must be set to a random value of at least 32 characters and 16 distinct characters");
  }
  return secret;
}

export function accessToken(userId: string, email: string, sessionId: string) {
  return jwt.sign({ sub: userId, email, sid: sessionId }, jwtSecret(), {
    expiresIn: (process.env.JWT_ACCESS_TTL || "15m") as jwt.SignOptions["expiresIn"]
  });
}

export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  const bearer = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
  if (!bearer) return res.status(401).json({ error: "Authentication required" });
  let payload: jwt.JwtPayload;
  try {
    payload = jwt.verify(bearer, jwtSecret()) as jwt.JwtPayload;
  } catch {
    return res.status(401).json({ error: "Invalid or expired token" });
  }
  if (typeof payload.sub !== "string" || typeof payload.sid !== "string") return res.status(401).json({ error: "Invalid access token" });
  try {
    const session = await prisma.session.findFirst({
      where: { id: payload.sid, userId: payload.sub, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { user: { select: { id: true, email: true } } }
    });
    if (!session) return res.status(401).json({ error: "Session is invalid or expired" });
    req.userId = session.user.id;
    req.userEmail = session.user.email;
    next();
  } catch (error) {
    next(error);
  }
}

export function refreshToken() {
  return crypto.randomBytes(48).toString("hex");
}
