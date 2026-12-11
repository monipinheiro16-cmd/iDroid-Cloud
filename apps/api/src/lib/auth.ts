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

export function accessToken(userId: string, email: string) {
  return jwt.sign({ sub: userId, email }, process.env.JWT_SECRET || "development-only-change-me", {
    expiresIn: (process.env.JWT_ACCESS_TTL || "15m") as jwt.SignOptions["expiresIn"]
  });
}

export async function requireAuth(req: AuthRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  const bearer = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
  const queryToken = typeof req.query.token === "string" ? req.query.token : undefined;
  const token = bearer || queryToken;
  if (!token) return res.status(401).json({ error: "Authentication required" });
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET || "development-only-change-me") as jwt.JwtPayload;
    const user = await prisma.user.findUnique({ where: { id: payload.sub as string }, select: { id: true, email: true } });
    if (!user) return res.status(401).json({ error: "Invalid account" });
    req.userId = user.id;
    req.userEmail = user.email;
    next();
  } catch {
    return res.status(401).json({ error: "Invalid or expired token" });
  }
}

export function refreshToken() {
  return crypto.randomBytes(48).toString("hex");
}
