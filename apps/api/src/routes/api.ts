import { Router } from "express";
import { randomBytes, createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, writeFile, readFile, rename, unlink, copyFile } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import multer from "multer";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { accessToken, hashPassword, refreshToken, requireAuth, sha256, verifyPassword, type AuthRequest } from "../lib/auth.js";
import { sendMail } from "../services/email.js";
import { getPushPublicKey, isPushConfigured, sendPush } from "../services/push.js";

export const apiRouter = Router();
const storageRoot = path.resolve(process.env.STORAGE_DIR || "./storage");
const temporaryUploads = path.join(storageRoot, ".upload-tmp");
const upload = multer({
  storage: multer.diskStorage({
    destination(_req, _file, callback) {
      mkdir(temporaryUploads, { recursive: true }).then(
        () => callback(null, temporaryUploads),
        error => callback(error as Error, "")
      );
    },
    filename(_req, _file, callback) {
      callback(null, randomBytes(24).toString("hex"));
    }
  }),
  limits: { fileSize: 100 * 1024 * 1024, files: 1 }
});

function jsonSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (_key, item) => typeof item === "bigint" ? item.toString() : item));
}

function safeUser<T extends { passwordHash: string }>(user: T) {
  return jsonSafe(Object.fromEntries(Object.entries(user).filter(([key]) => key !== "passwordHash"))) as Omit<T, "passwordHash">;
}

function safeFile<T extends { diskPath: string | null }>(file: T) {
  return jsonSafe(Object.fromEntries(Object.entries(file).filter(([key]) => key !== "diskPath"))) as Omit<T, "diskPath">;
}

function safeBackup<T extends { diskPath: string }>(backup: T) {
  return jsonSafe(Object.fromEntries(Object.entries(backup).filter(([key]) => key !== "diskPath"))) as Omit<T, "diskPath">;
}

function safeStoreApp<T extends { packagePath: string | null }>(app: T) {
  return jsonSafe(Object.fromEntries(Object.entries(app).filter(([key]) => key !== "packagePath"))) as Omit<T, "packagePath">;
}

function routeParam(req: AuthRequest, name: string) {
  const value = req.params[name];
  return Array.isArray(value) ? value[0] : value;
}

function safeDisplayName(value: string) {
  const name = path.basename(value.replaceAll("\\", "/"))
    .split("").filter(character => {
      const code = character.charCodeAt(0);
      return code >= 32 && code !== 127;
    }).join("").trim();
  if (!name || name === "." || name === ".." || name.length > 255) {
    throw Object.assign(new Error("Invalid file name"), { status: 400 });
  }
  return name;
}

function storedPath(value: string) {
  const resolved = path.resolve(value);
  const relative = path.relative(storageRoot, resolved);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw Object.assign(new Error("Invalid stored object path"), { status: 500 });
  }
  return resolved;
}

function hashFile(filePath: string) {
  return new Promise<string>((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", chunk => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function asyncRoute(fn: (req: AuthRequest, res: any, next: any) => Promise<any>) {
  return (req: AuthRequest, res: any, next: any) => Promise.resolve(fn(req, res, next)).catch(next);
}

async function createSession(userId: string, req: AuthRequest) {
  const raw = refreshToken();
  const days = Number(process.env.JWT_REFRESH_TTL_DAYS || 30);
  const session = await prisma.session.create({
    data: {
      userId,
      refreshHash: sha256(raw),
      userAgent: req.get("user-agent")?.slice(0, 500),
      ipAddress: req.ip,
      expiresAt: new Date(Date.now() + days * 86400000)
    }
  });
  return { raw, sessionId: session.id };
}

apiRouter.post("/auth/register", asyncRoute(async (req, res) => {
  const input = z.object({
    email: z.string().email().trim().toLowerCase(),
    password: z.string().min(10).max(128),
    displayName: z.string().trim().min(2).max(80)
  }).parse(req.body);
  if (await prisma.user.findUnique({ where: { email: input.email } })) {
    return res.status(409).json({ error: "Email already registered" });
  }
  let user;
  try {
    user = await prisma.user.create({
      data: { email: input.email, passwordHash: await hashPassword(input.password), displayName: input.displayName }
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return res.status(409).json({ error: "Email already registered" });
    }
    throw error;
  }
  const verify = randomBytes(32).toString("hex");
  await prisma.token.create({
    data: { userId: user.id, type: "email_verify", valueHash: sha256(verify), expiresAt: new Date(Date.now() + 86400000) }
  });
  const emailSent = await sendMail(user.email, "Verify your iDroid Cloud account",
    `Verify your account: ${process.env.APP_URL}/verify-email?token=${verify}`,
    `<p>Verify your iDroid Cloud account:</p><a href="${process.env.APP_URL}/verify-email?token=${verify}">Verify email</a>`);
  const session = await createSession(user.id, req);
  res.status(201).json({ accessToken: accessToken(user.id, user.email, session.sessionId), refreshToken: session.raw, user: safeUser(user), emailSent });
}));

apiRouter.post("/auth/login", asyncRoute(async (req, res) => {
  const input = z.object({ email: z.string().email(), password: z.string() }).parse(req.body);
  const user = await prisma.user.findUnique({ where: { email: input.email.toLowerCase() } });
  if (!user || !(await verifyPassword(input.password, user.passwordHash))) {
    return res.status(401).json({ error: "Invalid email or password" });
  }
  const session = await createSession(user.id, req);
  res.json({ accessToken: accessToken(user.id, user.email, session.sessionId), refreshToken: session.raw, user: safeUser(user) });
}));

apiRouter.post("/auth/refresh", asyncRoute(async (req, res) => {
  const input = z.object({ refreshToken: z.string().min(20) }).parse(req.body);
  const session = await prisma.session.findUnique({ where: { refreshHash: sha256(input.refreshToken) } });
  if (!session || session.revokedAt || session.expiresAt <= new Date()) {
    return res.status(401).json({ error: "Refresh session is invalid" });
  }
  const user = await prisma.user.findUnique({ where: { id: session.userId } });
  if (!user) return res.status(401).json({ error: "Account not found" });
  const nextRefreshToken = refreshToken();
  const rotated = await prisma.session.updateMany({
    where: { id: session.id, refreshHash: session.refreshHash, revokedAt: null, expiresAt: { gt: new Date() } },
    data: { refreshHash: sha256(nextRefreshToken) }
  });
  if (!rotated.count) return res.status(401).json({ error: "Refresh session is invalid" });
  res.json({
    accessToken: accessToken(user.id, user.email, session.id),
    refreshToken: nextRefreshToken
  });
}));

apiRouter.post("/auth/logout", asyncRoute(async (req, res) => {
  const input = z.object({ refreshToken: z.string().optional() }).parse(req.body);
  if (input.refreshToken) await prisma.session.updateMany({ where: { refreshHash: sha256(input.refreshToken) }, data: { revokedAt: new Date() } });
  res.status(204).send();
}));

apiRouter.post("/auth/verify-email", asyncRoute(async (req, res) => {
  const input = z.object({ token: z.string().min(20) }).parse(req.body);
  const token = await prisma.token.findUnique({ where: { valueHash: sha256(input.token) } });
  if (!token || token.type !== "email_verify" || token.expiresAt <= new Date()) {
    return res.status(400).json({ error: "Invalid or expired verification token" });
  }
  if (token.usedAt) {
    const user = await prisma.user.findUnique({ where: { id: token.userId }, select: { emailVerifiedAt: true } });
    if (user?.emailVerifiedAt) return res.json({ verified: true });
    return res.status(400).json({ error: "Invalid or expired verification token" });
  }
  const consumed = await prisma.$transaction(async tx => {
    const updated = await tx.token.updateMany({
      where: { id: token.id, type: "email_verify", usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() }
    });
    if (!updated.count) return false;
    await tx.user.update({ where: { id: token.userId }, data: { emailVerifiedAt: new Date() } });
    return true;
  });
  if (!consumed) {
    const user = await prisma.user.findUnique({ where: { id: token.userId }, select: { emailVerifiedAt: true } });
    if (user?.emailVerifiedAt) return res.json({ verified: true });
    return res.status(400).json({ error: "Invalid or expired verification token" });
  }
  res.json({ verified: true });
}));

apiRouter.post("/auth/forgot-password", asyncRoute(async (req, res) => {
  const input = z.object({ email: z.string().email() }).parse(req.body);
  const user = await prisma.user.findUnique({ where: { email: input.email.toLowerCase() } });
  if (user) {
    const raw = randomBytes(32).toString("hex");
    await prisma.token.create({ data: { userId: user.id, type: "password_reset", valueHash: sha256(raw), expiresAt: new Date(Date.now() + 3600000) } });
    await sendMail(user.email, "Reset your iDroid Cloud password",
      `Reset link: ${process.env.APP_URL}/reset-password?token=${raw}`,
      `<p>Reset your password:</p><a href="${process.env.APP_URL}/reset-password?token=${raw}">Reset password</a>`);
  }
  res.json({ message: "If the account exists, password reset instructions were sent" });
}));

apiRouter.post("/auth/resend-verification", requireAuth, asyncRoute(async (req, res) => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.userId } });
  if (user.emailVerifiedAt) return res.json({ verified: true, emailSent: false });
  const raw = randomBytes(32).toString("hex");
  await prisma.token.create({
    data: { userId: user.id, type: "email_verify", valueHash: sha256(raw), expiresAt: new Date(Date.now() + 86400000) }
  });
  const emailSent = await sendMail(user.email, "Verify your iDroid Cloud account",
    `Verify your account: ${process.env.APP_URL}/verify-email?token=${raw}`,
    `<p><a href="${process.env.APP_URL}/verify-email?token=${raw}">Verify email</a></p>`);
  res.json({ verified: false, emailSent });
}));

apiRouter.post("/auth/reset-password", asyncRoute(async (req, res) => {
  const input = z.object({ token: z.string().min(20), password: z.string().min(10).max(128) }).parse(req.body);
  const token = await prisma.token.findUnique({ where: { valueHash: sha256(input.token) } });
  if (!token || token.type !== "password_reset" || token.usedAt || token.expiresAt <= new Date()) {
    return res.status(400).json({ error: "Invalid or expired reset token" });
  }
  const passwordHash = await hashPassword(input.password);
  const updated = await prisma.$transaction(async tx => {
    const consumed = await tx.token.updateMany({
      where: { id: token.id, type: "password_reset", usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() }
    });
    if (!consumed.count) return false;
    await tx.user.update({ where: { id: token.userId }, data: { passwordHash } });
    await tx.session.updateMany({ where: { userId: token.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    return true;
  });
  if (!updated) return res.status(400).json({ error: "Invalid or expired reset token" });
  res.json({ reset: true });
}));

apiRouter.use(requireAuth);

apiRouter.get("/account", asyncRoute(async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.userId } });
  res.json(user ? safeUser(user) : null);
}));

apiRouter.patch("/account", asyncRoute(async (req, res) => {
  const input = z.object({
    displayName: z.string().trim().min(2).max(80).optional(),
    email: z.string().email().trim().toLowerCase().optional()
  }).parse(req.body);
  const existing = await prisma.user.findUniqueOrThrow({ where: { id: req.userId } });
  const emailChanged = Boolean(input.email && input.email !== existing.email);
  const user = await prisma.user.update({
    where: { id: req.userId },
    data: { displayName: input.displayName, ...(emailChanged ? { email: input.email, emailVerifiedAt: null } : {}) }
  });
  if (emailChanged) {
    const raw = randomBytes(32).toString("hex");
    await prisma.token.create({
      data: { userId: user.id, type: "email_verify", valueHash: sha256(raw), expiresAt: new Date(Date.now() + 86400000) }
    });
    await sendMail(user.email, "Verify your iDroid Cloud email",
      `Verify your account: ${process.env.APP_URL}/verify-email?token=${raw}`,
      `<p><a href="${process.env.APP_URL}/verify-email?token=${raw}">Verify email</a></p>`);
  }
  res.json(safeUser(user));
}));

apiRouter.get("/sessions", asyncRoute(async (req, res) => {
  const sessions = await prisma.session.findMany({ where: { userId: req.userId }, orderBy: { createdAt: "desc" } });
  res.json(jsonSafe(sessions.map(session =>
    Object.fromEntries(Object.entries(session).filter(([key]) => key !== "refreshHash"))
  )));
}));

apiRouter.delete("/sessions/:id", asyncRoute(async (req, res) => {
  await prisma.session.updateMany({ where: { id: routeParam(req, "id"), userId: req.userId }, data: { revokedAt: new Date() } });
  res.status(204).send();
}));

apiRouter.post("/activation/register", asyncRoute(async (req, res) => {
  const input = z.object({ name: z.string().min(1).max(80), platform: z.string().min(1).max(40), model: z.string().optional(), osVersion: z.string().optional() }).parse(req.body);
  const activationKey = `IDR-${randomBytes(18).toString("base64url").toUpperCase()}`;
  const device = await prisma.device.create({ data: { userId: req.userId!, activationKey, ...input } });
  await prisma.deviceActivity.create({ data: { deviceId: device.id, action: "activated" } });
  res.status(201).json(jsonSafe(device));
}));

apiRouter.get("/activation/:key", asyncRoute(async (req, res) => {
  const device = await prisma.device.findUnique({ where: { activationKey: routeParam(req, "key") } });
  if (!device || device.userId !== req.userId) return res.status(404).json({ error: "Activation not found" });
  res.json(jsonSafe(device));
}));

apiRouter.get("/devices", asyncRoute(async (req, res) => {
  const devices = await prisma.device.findMany({ where: { userId: req.userId }, include: { activity: { orderBy: { createdAt: "desc" }, take: 20 } }, orderBy: { lastSeenAt: "desc" } });
  res.json(jsonSafe(devices));
}));

apiRouter.patch("/devices/:id", asyncRoute(async (req, res) => {
  const input = z.object({ name: z.string().min(1).max(80).optional(), active: z.boolean().optional() }).parse(req.body);
  const id = routeParam(req, "id");
  const device = await prisma.device.updateMany({ where: { id, userId: req.userId }, data: input });
  if (!device.count) return res.status(404).json({ error: "Device not found" });
  await prisma.deviceActivity.create({ data: { deviceId: id, action: input.active === false ? "deactivated" : input.active === true ? "activated" : "updated" } });
  res.json({ updated: true });
}));

apiRouter.delete("/devices/:id", asyncRoute(async (req, res) => {
  const id = routeParam(req, "id");
  const count = await prisma.device.updateMany({ where: { id, userId: req.userId, active: true }, data: { active: false } });
  if (!count.count) return res.status(404).json({ error: "Device not found or already removed" });
  await prisma.deviceActivity.create({ data: { deviceId: id, action: "removed" } });
  res.status(204).send();
}));

apiRouter.get("/files", asyncRoute(async (req, res) => {
  const parentId = typeof req.query.parentId === "string" ? req.query.parentId : null;
  const deleted = req.query.trashed === "true";
  const files = await prisma.cloudFile.findMany({
    where: {
      userId: req.userId,
      parentId: deleted ? (typeof req.query.parentId === "string" ? req.query.parentId : undefined) : parentId,
      deletedAt: deleted ? { not: null } : null
    },
    orderBy: [{ isFolder: "desc" }, { name: "asc" }]
  });
  res.json(files.map(safeFile));
}));

apiRouter.post("/files/folders", asyncRoute(async (req, res) => {
  const input = z.object({ name: z.string().trim().min(1).max(255), parentId: z.string().nullable().optional() }).parse(req.body);
  if (input.parentId) {
    const parent = await prisma.cloudFile.findFirst({ where: { id: input.parentId, userId: req.userId, isFolder: true, deletedAt: null } });
    if (!parent) return res.status(404).json({ error: "Parent folder not found" });
  }
  const folder = await prisma.cloudFile.create({ data: { userId: req.userId!, name: safeDisplayName(input.name), parentId: input.parentId, isFolder: true } });
  res.status(201).json(jsonSafe(folder));
}));

apiRouter.post("/files/upload", upload.single("file"), asyncRoute(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "File is required" });
  let quotaReserved = false;
  let diskPath: string | undefined;
  try {
    const parentId = typeof req.body.parentId === "string" && req.body.parentId ? req.body.parentId : null;
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.userId } });
    if (parentId) {
      const parent = await prisma.cloudFile.findFirst({ where: { id: parentId, userId: req.userId, isFolder: true, deletedAt: null } });
      if (!parent) return res.status(404).json({ error: "Parent folder not found" });
    }
    const size = BigInt(req.file.size);
    const quota = await prisma.user.updateMany({
      where: { id: user.id, storageUsed: { lte: user.storageQuota - size } },
      data: { storageUsed: { increment: size } }
    });
    if (!quota.count) return res.status(413).json({ error: "Storage quota exceeded" });
    quotaReserved = true;
    diskPath = path.join(storageRoot, user.id, randomBytes(24).toString("hex"));
    await mkdir(path.dirname(diskPath), { recursive: true });
    const sha = await hashFile(req.file.path);
    await rename(req.file.path, diskPath);
    const file = await prisma.cloudFile.create({
      data: {
        userId: user.id, parentId, name: safeDisplayName(req.file.originalname),
        mimeType: req.file.mimetype, size, sha256: sha, diskPath
      }
    });
    quotaReserved = false;
    res.status(201).json(safeFile(file));
  } catch (error) {
    if (quotaReserved) {
      await prisma.user.update({ where: { id: req.userId }, data: { storageUsed: { decrement: BigInt(req.file.size) } } });
    }
    if (diskPath) await unlink(diskPath).catch(() => undefined);
    throw error;
  } finally {
    await unlink(req.file.path).catch(() => undefined);
  }
}));

apiRouter.get("/files/:id/download", asyncRoute(async (req, res) => {
  const file = await prisma.cloudFile.findFirst({ where: { id: routeParam(req, "id"), userId: req.userId, isFolder: false, deletedAt: null } });
  if (!file?.diskPath) return res.status(404).json({ error: "File not found" });
  const diskPath = storedPath(file.diskPath);
  if (file.sha256 && await hashFile(diskPath) !== file.sha256) return res.status(409).json({ error: "File integrity check failed" });
  res.download(diskPath, file.name);
}));

apiRouter.delete("/files/:id", asyncRoute(async (req, res) => {
  const file = await prisma.cloudFile.findFirst({ where: { id: routeParam(req, "id"), userId: req.userId, deletedAt: null } });
  if (!file) return res.status(404).json({ error: "File not found" });
  if (file.isFolder && await prisma.cloudFile.count({ where: { userId: req.userId, parentId: file.id, deletedAt: null } })) {
    return res.status(409).json({ error: "Folder must be empty before deletion" });
  }
  const deleted = await prisma.$transaction(async tx => {
    const result = await tx.cloudFile.updateMany({ where: { id: file.id, userId: req.userId, deletedAt: null }, data: { deletedAt: new Date() } });
    if (!result.count) return false;
    await tx.user.update({ where: { id: req.userId }, data: { storageUsed: { decrement: file.size } } });
    return true;
  });
  if (!deleted) return res.status(404).json({ error: "File not found" });
  res.status(204).send();
}));

apiRouter.post("/files/:id/recover", asyncRoute(async (req, res) => {
  const file = await prisma.cloudFile.findFirst({ where: { id: routeParam(req, "id"), userId: req.userId, deletedAt: { not: null } } });
  if (!file) return res.status(404).json({ error: "Deleted file not found" });
  const restored = await prisma.$transaction(async tx => {
    const user = await tx.user.findUniqueOrThrow({ where: { id: req.userId } });
    const quota = await tx.user.updateMany({
      where: { id: req.userId, storageUsed: { lte: user.storageQuota - file.size } },
      data: { storageUsed: { increment: file.size } }
    });
    if (!quota.count) return false;
    const result = await tx.cloudFile.updateMany({ where: { id: file.id, userId: req.userId, deletedAt: { not: null } }, data: { deletedAt: null } });
    if (!result.count) {
      await tx.user.update({ where: { id: req.userId }, data: { storageUsed: { decrement: file.size } } });
      return false;
    }
    return true;
  });
  if (!restored) return res.status(413).json({ error: "Storage quota exceeded or file is no longer deleted" });
  res.json(safeFile(file));
}));

apiRouter.get("/backups", asyncRoute(async (req, res) => {
  const backups = await prisma.backup.findMany({ where: { userId: req.userId }, orderBy: { createdAt: "desc" } });
  res.json(backups.map(safeBackup));
}));

apiRouter.post("/backups", asyncRoute(async (req, res) => {
  const input = z.object({ name: z.string().trim().min(1).max(100).optional(), description: z.string().max(500).optional() }).parse(req.body);
  const entries = await prisma.cloudFile.findMany({ where: { userId: req.userId, deletedAt: null } });
  const backupId = randomBytes(16).toString("hex");
  const backupDir = path.join(storageRoot, "backups", req.userId!, backupId);
  await mkdir(backupDir, { recursive: true });
  const manifestEntries: Array<Record<string, unknown>> = [];
  let totalSize = 0n;
  for (const entry of entries) {
    if (entry.isFolder) {
      manifestEntries.push({ id: entry.id, name: entry.name, parentId: entry.parentId, isFolder: true });
      continue;
    }
    if (!entry.diskPath) throw new Error(`Cloud file ${entry.id} has no stored object`);
    const source = storedPath(entry.diskPath);
    if (entry.sha256 && await hashFile(source) !== entry.sha256) {
      throw Object.assign(new Error(`Cloud file integrity check failed for ${entry.name}`), { status: 409 });
    }
    const objectName = `${entry.id}-${randomBytes(8).toString("hex")}.blob`;
    const objectPath = path.join(backupDir, objectName);
    await copyFile(source, objectPath);
    const sha = await hashFile(objectPath);
    manifestEntries.push({
      id: entry.id, name: entry.name, parentId: entry.parentId, isFolder: false,
      mimeType: entry.mimeType, size: entry.size.toString(), sha256: sha, objectName
    });
    totalSize += entry.size;
  }
  const diskPath = path.join(backupDir, "manifest.json");
  await writeFile(diskPath, JSON.stringify({ version: 1, createdAt: new Date().toISOString(), entries: manifestEntries }, null, 2));
  const bytes = await readFile(diskPath);
  const sha = createHash("sha256").update(bytes).digest("hex");
  const backup = await prisma.backup.create({
    data: {
      userId: req.userId!, name: input.name || `Backup ${new Date().toISOString()}`,
      description: input.description, diskPath, size: totalSize + BigInt(bytes.length), sha256: sha
    }
  });
  res.status(201).json(safeBackup(backup));
}));

async function createBackupArchive(manifestPath: string) {
  const backupDir = path.dirname(manifestPath);
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { entries: Array<{ objectName?: string }> };
  const archivePath = `${manifestPath}.tar.gz`;
  const names = ["manifest.json", ...manifest.entries.flatMap(entry => entry.objectName ? [entry.objectName] : [])];
  await new Promise<void>((resolve, reject) => {
    const tar = spawn("tar", ["-czf", archivePath, "-C", backupDir, ...names], { stdio: "ignore" });
    tar.once("error", reject);
    tar.once("close", code => code === 0 ? resolve() : reject(new Error("Could not create backup archive")));
  });
  return archivePath;
}

apiRouter.get("/backups/:id/download", asyncRoute(async (req, res) => {
  const backup = await prisma.backup.findFirst({ where: { id: routeParam(req, "id"), userId: req.userId } });
  if (!backup) return res.status(404).json({ error: "Backup not found" });
  const archivePath = await createBackupArchive(storedPath(backup.diskPath));
  res.download(archivePath, `${safeDisplayName(backup.name)}.tar.gz`);
}));

apiRouter.post("/backups/:id/restore", asyncRoute(async (req, res) => {
  const backup = await prisma.backup.findFirst({ where: { id: routeParam(req, "id"), userId: req.userId } });
  if (!backup) return res.status(404).json({ error: "Backup not found" });
  const manifestPath = storedPath(backup.diskPath);
  const bytes = await readFile(manifestPath);
  if (createHash("sha256").update(bytes).digest("hex") !== backup.sha256) return res.status(409).json({ error: "Backup integrity check failed" });
  const manifest = z.object({
    version: z.literal(1),
    entries: z.array(z.object({
      id: z.string(), name: z.string().min(1).max(255), parentId: z.string().nullable(),
      isFolder: z.boolean(), mimeType: z.string().nullable().optional(),
      size: z.string().regex(/^\d+$/).optional(), sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
      objectName: z.string().regex(/^[a-zA-Z0-9._-]+$/).optional()
    }))
  }).parse(JSON.parse(bytes.toString()));
  const backupDir = path.dirname(manifestPath);
  const files = manifest.entries.filter(entry => !entry.isFolder);
  const verified = await Promise.all(files.map(async entry => {
    if (!entry.objectName || !entry.sha256) throw new Error("Backup manifest is missing file integrity metadata");
    const source = storedPath(path.join(backupDir, entry.objectName));
    if (await hashFile(source) !== entry.sha256) throw Object.assign(new Error("Backup file integrity check failed"), { status: 409 });
    return { entry, source, size: BigInt(entry.size || "0") };
  }));
  const sourceById = new Map(verified.map(file => [file.entry.id, file]));
  const folderById = new Map<string, string>();
  const pending = [...manifest.entries];
  const ordered: typeof manifest.entries = [];
  const validParents = new Set<string>();
  while (pending.length) {
    const index = pending.findIndex(entry => entry.parentId === null || validParents.has(entry.parentId));
    if (index < 0) return res.status(409).json({ error: "Backup contains an invalid folder hierarchy" });
    const [entry] = pending.splice(index, 1);
    ordered.push(entry);
    if (entry.isFolder) validParents.add(entry.id);
  }
  const totalRestoreSize = verified.reduce((total, file) => total + file.size, 0n);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.userId } });
  const quota = await prisma.user.updateMany({
    where: { id: req.userId, storageUsed: { lte: user.storageQuota - totalRestoreSize } },
    data: { storageUsed: { increment: totalRestoreSize } }
  });
  if (!quota.count) return res.status(413).json({ error: "Storage quota exceeded while restoring backup" });
  let committedSize = 0n;
  let restored = 0;
  try {
    for (const entry of ordered) {
    const parentId = entry.parentId ? folderById.get(entry.parentId)! : null;
    if (entry.isFolder) {
      const folder = await prisma.cloudFile.create({ data: { userId: req.userId!, name: safeDisplayName(entry.name), parentId, isFolder: true } });
      folderById.set(entry.id, folder.id);
      continue;
    }
    const item = sourceById.get(entry.id);
    if (!item) throw Object.assign(new Error("Backup file payload is missing"), { status: 409 });
    const diskPath = path.join(storageRoot, req.userId!, randomBytes(24).toString("hex"));
    try {
      await mkdir(path.dirname(diskPath), { recursive: true });
      await copyFile(item.source, diskPath);
      await prisma.cloudFile.create({
        data: {
          userId: req.userId!, name: safeDisplayName(entry.name), parentId, isFolder: false,
          mimeType: entry.mimeType || null, size: item.size, sha256: entry.sha256,
          diskPath
        }
      });
      committedSize += item.size;
      restored++;
    } catch (error) {
      await unlink(diskPath).catch(() => undefined);
      throw error;
    }
    }
  } catch (error) {
    const uncommittedSize = totalRestoreSize - committedSize;
    if (uncommittedSize > 0) {
      await prisma.user.update({ where: { id: req.userId }, data: { storageUsed: { decrement: uncommittedSize } } });
    }
    throw error;
  }
  res.json({ restored, integrity: "verified" });
}));

apiRouter.get("/sync", asyncRoute(async (req, res) => {
  const items = await prisma.syncItem.findMany({ where: { userId: req.userId, deletedAt: null }, orderBy: { updatedAt: "desc" } });
  res.json(jsonSafe(items));
}));

apiRouter.put("/sync/:key", asyncRoute(async (req, res) => {
  const input = z.object({
    value: z.unknown().refine(value => value !== undefined),
    revision: z.number().int().positive().optional(),
    deviceId: z.string().optional()
  }).parse(req.body);
  const key = routeParam(req, "key");
  if (input.deviceId) {
    const device = await prisma.device.findFirst({ where: { id: input.deviceId, userId: req.userId, active: true } });
    if (!device) return res.status(404).json({ error: "Active device not found" });
  }
  const value = input.value === null ? Prisma.JsonNull : input.value as Prisma.InputJsonValue;
  try {
    const item = await prisma.$transaction(async tx => {
      const current = await tx.syncItem.findUnique({ where: { userId_key: { userId: req.userId!, key } } });
      if (current && input.revision !== current.revision) {
        throw Object.assign(new Error("Revision conflict"), { status: 409, current: jsonSafe(current) });
      }
      const revision = (current?.revision || 0) + 1;
      let updated;
      if (current) {
        const result = await tx.syncItem.updateMany({
          where: { id: current.id, revision: current.revision },
          data: { value, revision, deletedAt: null }
        });
        if (!result.count) throw Object.assign(new Error("Revision conflict"), { status: 409 });
        updated = await tx.syncItem.findUniqueOrThrow({ where: { id: current.id } });
      } else {
        updated = await tx.syncItem.create({ data: { userId: req.userId!, key, value, revision } });
      }
      await tx.syncChange.create({ data: { itemId: updated.id, deviceId: input.deviceId, revision, value } });
      return updated;
    });
    res.json(jsonSafe(item));
  } catch (error) {
    if ((error as { status?: number }).status === 409) {
      const current = await prisma.syncItem.findUnique({ where: { userId_key: { userId: req.userId!, key } } });
      return res.status(409).json({ error: "Revision conflict", current: jsonSafe(current), yourRevision: input.revision });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return res.status(409).json({ error: "Revision conflict; reload the current value and retry" });
    }
    throw error;
  }
}));

apiRouter.get("/sync/:key/history", asyncRoute(async (req, res) => {
  const key = routeParam(req, "key");
  const item = await prisma.syncItem.findUnique({ where: { userId_key: { userId: req.userId!, key } } });
  if (!item) return res.status(404).json({ error: "Sync key not found" });
  const changes = await prisma.syncChange.findMany({ where: { itemId: item.id }, orderBy: { createdAt: "desc" } });
  res.json(jsonSafe(changes));
}));

apiRouter.delete("/sync/:key", asyncRoute(async (req, res) => {
  const { revision } = z.object({ revision: z.number().int().positive() }).parse(req.body);
  const key = routeParam(req, "key");
  const result = await prisma.$transaction(async tx => {
    const item = await tx.syncItem.findUnique({ where: { userId_key: { userId: req.userId!, key } } });
    if (!item || item.deletedAt) return { status: 404 as const };
    if (item.revision !== revision) return { status: 409 as const, item };
    const nextRevision = item.revision + 1;
    const updated = await tx.syncItem.updateMany({
      where: { id: item.id, revision },
      data: { deletedAt: new Date(), revision: nextRevision }
    });
    if (!updated.count) return { status: 409 as const };
    const historyValue = item.value === null ? Prisma.JsonNull : item.value as Prisma.InputJsonValue;
    await tx.syncChange.create({ data: { itemId: item.id, revision: nextRevision, value: historyValue } });
    return { status: 204 as const };
  });
  if (result.status === 404) return res.status(404).json({ error: "Sync key not found" });
  if (result.status === 409) {
    return res.status(409).json({
      error: "Revision conflict",
      current: jsonSafe("item" in result ? result.item : null),
      yourRevision: revision
    });
  }
  res.status(204).send();
}));

apiRouter.get("/push/public-key", (_req, res) => res.json({ publicKey: getPushPublicKey(), configured: isPushConfigured() }));

apiRouter.get("/push/subscriptions", asyncRoute(async (req, res) => {
  const subscriptions = await prisma.pushSubscription.findMany({
    where: { userId: req.userId },
    select: { id: true, deviceId: true, endpoint: true, createdAt: true },
    orderBy: { createdAt: "desc" }
  });
  res.json(jsonSafe(subscriptions));
}));

apiRouter.post("/push/subscriptions", asyncRoute(async (req, res) => {
  const input = z.object({ endpoint: z.string().url(), keys: z.object({ p256dh: z.string(), auth: z.string() }), deviceId: z.string().optional() }).parse(req.body);
  const endpoint = new URL(input.endpoint);
  const configuredHosts = (process.env.PUSH_ALLOWED_HOSTS || "fcm.googleapis.com,updates.push.services.mozilla.com,notify.windows.com")
    .split(",").map(host => host.trim().toLowerCase()).filter(Boolean);
  const endpointHost = endpoint.hostname.toLowerCase();
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password
      || !configuredHosts.some(host => endpointHost === host || endpointHost.endsWith(`.${host}`))) {
    return res.status(400).json({ error: "Push endpoint host is not allowed; configure PUSH_ALLOWED_HOSTS for your provider" });
  }
  if (input.deviceId) {
    const device = await prisma.device.findFirst({ where: { id: input.deviceId, userId: req.userId } });
    if (!device) return res.status(404).json({ error: "Device not found" });
  }
  const existing = await prisma.pushSubscription.findUnique({ where: { endpoint: input.endpoint } });
  if (existing && existing.userId !== req.userId) return res.status(409).json({ error: "Subscription already belongs to another account" });
  try {
    const subscription = existing
      ? await prisma.pushSubscription.update({
        where: { id: existing.id, userId: req.userId },
        data: { p256dh: input.keys.p256dh, auth: input.keys.auth, deviceId: input.deviceId }
      })
      : await prisma.pushSubscription.create({
        data: { userId: req.userId!, endpoint: input.endpoint, p256dh: input.keys.p256dh, auth: input.keys.auth, deviceId: input.deviceId }
      });
    res.status(201).json(jsonSafe(subscription));
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return res.status(409).json({ error: "Subscription already exists" });
    }
    throw error;
  }
}));

apiRouter.delete("/push/subscriptions/:id", asyncRoute(async (req, res) => {
  const deleted = await prisma.pushSubscription.deleteMany({ where: { id: routeParam(req, "id"), userId: req.userId } });
  if (!deleted.count) return res.status(404).json({ error: "Subscription not found" });
  res.status(204).send();
}));

apiRouter.post("/push/test", asyncRoute(async (req, res) => {
  if (!isPushConfigured()) return res.status(503).json({ error: "VAPID push credentials are not configured" });
  const subscriptions = await prisma.pushSubscription.findMany({ where: { userId: req.userId } });
  const results = await Promise.allSettled(subscriptions.map(s => sendPush(s, { title: "iDroid Cloud", body: "Push notification test", data: { type: "test" } })));
  const expiredIds = results.flatMap((result, index) => {
    if (result.status !== "rejected") return [];
    const statusCode = (result.reason as { statusCode?: number }).statusCode;
    return statusCode === 404 || statusCode === 410 ? [subscriptions[index].id] : [];
  });
  if (expiredIds.length) await prisma.pushSubscription.deleteMany({ where: { id: { in: expiredIds }, userId: req.userId } });
  await prisma.notification.create({ data: { userId: req.userId!, title: "iDroid Cloud", body: "Push notification test", data: { type: "test" } } });
  const delivered = results.filter(result => result.status === "fulfilled").length;
  res.json({ deliveredTo: delivered, failed: results.length - delivered });
}));

apiRouter.get("/notifications", asyncRoute(async (req, res) => {
  const notifications = await prisma.notification.findMany({ where: { userId: req.userId }, orderBy: { createdAt: "desc" } });
  res.json(jsonSafe(notifications));
}));

apiRouter.post("/notifications/:id/read", asyncRoute(async (req, res) => {
  await prisma.notification.updateMany({ where: { id: routeParam(req, "id"), userId: req.userId }, data: { readAt: new Date() } });
  res.status(204).send();
}));

apiRouter.get("/store/apps", asyncRoute(async (_req, res) => {
  const apps = await prisma.storeApp.findMany({ where: { published: true, packagePath: { not: null } }, orderBy: { updatedAt: "desc" } });
  res.json(apps.map(safeStoreApp));
}));

apiRouter.get("/store/apps/:slug", asyncRoute(async (req, res) => {
  const app = await prisma.storeApp.findUnique({ where: { slug: routeParam(req, "slug") } });
  if (!app?.published || !app.packagePath) return res.status(404).json({ error: "App not found" });
  res.json(safeStoreApp(app));
}));

apiRouter.post("/store/apps", asyncRoute(async (req, res) => {
  const input = z.object({
    slug: z.string().regex(/^[a-z0-9-]+$/),
    name: z.string().trim().min(1).max(100),
    description: z.string().min(1).max(5000),
    version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/).default("1.0.0"),
    iconUrl: z.string().url().optional(),
    published: z.boolean().default(false)
  }).parse(req.body);
  const app = await prisma.storeApp.create({ data: { ownerId: req.userId!, ...input } });
  res.status(201).json(safeStoreApp(app));
}));

apiRouter.patch("/store/apps/:slug", asyncRoute(async (req, res) => {
  const input = z.object({
    name: z.string().trim().min(1).max(100).optional(),
    description: z.string().min(1).max(5000).optional(),
    published: z.boolean().optional()
  }).parse(req.body);
  const app = await prisma.storeApp.findFirst({ where: { slug: routeParam(req, "slug"), ownerId: req.userId } });
  if (!app) return res.status(404).json({ error: "App not found" });
  if (input.published && !app.packagePath) return res.status(409).json({ error: "Upload an app package before publishing" });
  const updated = await prisma.storeApp.update({ where: { id: app.id }, data: input });
  res.json(safeStoreApp(updated));
}));

apiRouter.post("/store/apps/:slug/package", upload.single("package"), asyncRoute(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Package is required" });
  let diskPath: string | undefined;
  try {
    const app = await prisma.storeApp.findUnique({ where: { slug: routeParam(req, "slug") } });
    if (!app || app.ownerId !== req.userId) return res.status(404).json({ error: "App not found" });
    const version = z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/).parse(req.body.version || app.version);
    const dir = path.join(storageRoot, "packages", app.id);
    await mkdir(dir, { recursive: true });
    diskPath = path.join(dir, randomBytes(24).toString("hex"));
    const sha = await hashFile(req.file.path);
    await rename(req.file.path, diskPath);
    const updated = await prisma.$transaction(async tx => {
      await tx.storeAppVersion.upsert({
        where: { appId_version: { appId: app.id, version } },
        update: { packagePath: diskPath!, packageSha: sha, size: BigInt(req.file!.size) },
        create: { appId: app.id, version, packagePath: diskPath!, packageSha: sha, size: BigInt(req.file!.size) }
      });
      return tx.storeApp.update({
        where: { id: app.id },
        data: { version, packagePath: diskPath!, packageSha: sha, size: BigInt(req.file!.size) }
      });
    });
    res.json(safeStoreApp(updated));
  } catch (error) {
    if (diskPath) await unlink(diskPath).catch(() => undefined);
    throw error;
  } finally {
    await unlink(req.file.path).catch(() => undefined);
  }
}));

apiRouter.get("/store/apps/:slug/versions", asyncRoute(async (req, res) => {
  const app = await prisma.storeApp.findUnique({ where: { slug: routeParam(req, "slug") } });
  if (!app?.published) return res.status(404).json({ error: "App not found" });
  const versions = await prisma.storeAppVersion.findMany({ where: { appId: app.id }, orderBy: { createdAt: "desc" } });
  res.json(jsonSafe(versions.map(version =>
    Object.fromEntries(Object.entries(version).filter(([key]) => key !== "packagePath"))
  )));
}));

apiRouter.get("/store/apps/:slug/versions/:version/download", asyncRoute(async (req, res) => {
  const app = await prisma.storeApp.findUnique({ where: { slug: routeParam(req, "slug") } });
  if (!app?.published) return res.status(404).json({ error: "App not found" });
  const version = await prisma.storeAppVersion.findUnique({
    where: { appId_version: { appId: app.id, version: routeParam(req, "version") } }
  });
  if (!version) return res.status(404).json({ error: "App version not found" });
  const packagePath = storedPath(version.packagePath);
  if (await hashFile(packagePath) !== version.packageSha) return res.status(409).json({ error: "Package integrity check failed" });
  res.download(packagePath, `${app.slug}-${version.version}.package`);
}));

apiRouter.get("/store/apps/:slug/download", asyncRoute(async (req, res) => {
  const app = await prisma.storeApp.findUnique({ where: { slug: routeParam(req, "slug") } });
  if (!app?.published || !app.packagePath) return res.status(404).json({ error: "Package not found" });
  const packagePath = storedPath(app.packagePath);
  if (!app.packageSha || await hashFile(packagePath) !== app.packageSha) {
    return res.status(409).json({ error: "Package integrity check failed" });
  }
  res.download(packagePath, `${app.slug}-${app.version}.package`);
}));
