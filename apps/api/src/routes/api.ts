import { Router } from "express";
import { randomBytes, createHash } from "node:crypto";
import { mkdir, writeFile, readFile, stat, unlink, cp } from "node:fs/promises";
import path from "node:path";
import multer from "multer";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { accessToken, hashPassword, refreshToken, requireAuth, sha256, verifyPassword, type AuthRequest } from "../lib/auth.js";
import { sendMail } from "../services/email.js";
import { getPushPublicKey, isPushConfigured, sendPush } from "../services/push.js";

export const apiRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 250 * 1024 * 1024 } });
const storageRoot = path.resolve(process.env.STORAGE_DIR || "./storage");
const big = (value: bigint | number) => value.toString();

function jsonSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (_key, item) => typeof item === "bigint" ? item.toString() : item));
}

function routeParam(req: AuthRequest, name: string) {
  const value = req.params[name];
  return Array.isArray(value) ? value[0] : value;
}

function asyncRoute(fn: (req: AuthRequest, res: any, next: any) => Promise<any>) {
  return (req: AuthRequest, res: any, next: any) => Promise.resolve(fn(req, res, next)).catch(next);
}

async function createSession(userId: string, req: AuthRequest) {
  const raw = refreshToken();
  const days = Number(process.env.JWT_REFRESH_TTL_DAYS || 30);
  await prisma.session.create({
    data: {
      userId,
      refreshHash: sha256(raw),
      userAgent: req.get("user-agent")?.slice(0, 500),
      ipAddress: req.ip,
      expiresAt: new Date(Date.now() + days * 86400000)
    }
  });
  return raw;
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
  const user = await prisma.user.create({
    data: { email: input.email, passwordHash: await hashPassword(input.password), displayName: input.displayName }
  });
  const verify = randomBytes(32).toString("hex");
  await prisma.token.create({
    data: { userId: user.id, type: "email_verify", valueHash: sha256(verify), expiresAt: new Date(Date.now() + 86400000) }
  });
  await sendMail(user.email, "Verify your iDroid Cloud account",
    `Verify your account: ${process.env.APP_URL}/verify-email?token=${verify}`,
    `<p>Verify your iDroid Cloud account:</p><a href="${process.env.APP_URL}/verify-email?token=${verify}">Verify email</a>`);
  const refresh = await createSession(user.id, req);
  res.status(201).json({ accessToken: accessToken(user.id, user.email), refreshToken: refresh, user: jsonSafe(user) });
}));

apiRouter.post("/auth/login", asyncRoute(async (req, res) => {
  const input = z.object({ email: z.string().email(), password: z.string() }).parse(req.body);
  const user = await prisma.user.findUnique({ where: { email: input.email.toLowerCase() } });
  if (!user || !(await verifyPassword(input.password, user.passwordHash))) {
    return res.status(401).json({ error: "Invalid email or password" });
  }
  const refresh = await createSession(user.id, req);
  res.json({ accessToken: accessToken(user.id, user.email), refreshToken: refresh, user: jsonSafe(user) });
}));

apiRouter.post("/auth/refresh", asyncRoute(async (req, res) => {
  const input = z.object({ refreshToken: z.string().min(20) }).parse(req.body);
  const session = await prisma.session.findUnique({ where: { refreshHash: sha256(input.refreshToken) } });
  if (!session || session.revokedAt || session.expiresAt <= new Date()) {
    return res.status(401).json({ error: "Refresh session is invalid" });
  }
  const user = await prisma.user.findUnique({ where: { id: session.userId } });
  if (!user) return res.status(401).json({ error: "Account not found" });
  res.json({ accessToken: accessToken(user.id, user.email) });
}));

apiRouter.post("/auth/logout", asyncRoute(async (req, res) => {
  const input = z.object({ refreshToken: z.string().optional() }).parse(req.body);
  if (input.refreshToken) await prisma.session.updateMany({ where: { refreshHash: sha256(input.refreshToken) }, data: { revokedAt: new Date() } });
  res.status(204).send();
}));

apiRouter.post("/auth/verify-email", asyncRoute(async (req, res) => {
  const input = z.object({ token: z.string().min(20) }).parse(req.body);
  const token = await prisma.token.findUnique({ where: { valueHash: sha256(input.token) } });
  if (!token || token.type !== "email_verify" || token.usedAt || token.expiresAt <= new Date()) {
    return res.status(400).json({ error: "Invalid or expired verification token" });
  }
  await prisma.$transaction([
    prisma.token.update({ where: { id: token.id }, data: { usedAt: new Date() } }),
    prisma.user.update({ where: { id: token.userId }, data: { emailVerifiedAt: new Date() } })
  ]);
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

apiRouter.post("/auth/reset-password", asyncRoute(async (req, res) => {
  const input = z.object({ token: z.string().min(20), password: z.string().min(10).max(128) }).parse(req.body);
  const token = await prisma.token.findUnique({ where: { valueHash: sha256(input.token) } });
  if (!token || token.type !== "password_reset" || token.usedAt || token.expiresAt <= new Date()) {
    return res.status(400).json({ error: "Invalid or expired reset token" });
  }
  await prisma.$transaction([
    prisma.user.update({ where: { id: token.userId }, data: { passwordHash: await hashPassword(input.password) } }),
    prisma.token.update({ where: { id: token.id }, data: { usedAt: new Date() } }),
    prisma.session.updateMany({ where: { userId: token.userId }, data: { revokedAt: new Date() } })
  ]);
  res.json({ reset: true });
}));

apiRouter.use(requireAuth);

apiRouter.get("/account", asyncRoute(async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.userId } });
  res.json(jsonSafe(user));
}));

apiRouter.patch("/account", asyncRoute(async (req, res) => {
  const input = z.object({ displayName: z.string().trim().min(2).max(80).optional(), email: z.string().email().optional() }).parse(req.body);
  const user = await prisma.user.update({ where: { id: req.userId }, data: input });
  res.json(jsonSafe(user));
}));

apiRouter.get("/sessions", asyncRoute(async (req, res) => {
  const sessions = await prisma.session.findMany({ where: { userId: req.userId }, orderBy: { createdAt: "desc" } });
  res.json(jsonSafe(sessions.map(({ refreshHash, ...s }) => s)));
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
  const device = await prisma.device.updateMany({ where: { id: routeParam(req, "id"), userId: req.userId }, data: input });
  if (!device.count) return res.status(404).json({ error: "Device not found" });
  await prisma.deviceActivity.create({ data: { deviceId: routeParam(req, "id"), action: input.active === false ? "deactivated" : "updated" } });
  res.json({ updated: true });
}));

apiRouter.delete("/devices/:id", asyncRoute(async (req, res) => {
  const count = await prisma.device.deleteMany({ where: { id: routeParam(req, "id"), userId: req.userId } });
  if (!count.count) return res.status(404).json({ error: "Device not found" });
  res.status(204).send();
}));

apiRouter.get("/files", asyncRoute(async (req, res) => {
  const parentId = typeof req.query.parentId === "string" ? req.query.parentId : null;
  const files = await prisma.cloudFile.findMany({ where: { userId: req.userId, parentId, deletedAt: null }, orderBy: [{ isFolder: "desc" }, { name: "asc" }] });
  res.json(jsonSafe(files));
}));

apiRouter.post("/files/folders", asyncRoute(async (req, res) => {
  const input = z.object({ name: z.string().trim().min(1).max(255), parentId: z.string().nullable().optional() }).parse(req.body);
  if (input.parentId) {
    const parent = await prisma.cloudFile.findFirst({ where: { id: input.parentId, userId: req.userId, isFolder: true, deletedAt: null } });
    if (!parent) return res.status(404).json({ error: "Parent folder not found" });
  }
  const folder = await prisma.cloudFile.create({ data: { userId: req.userId!, name: input.name, parentId: input.parentId, isFolder: true } });
  res.status(201).json(jsonSafe(folder));
}));

apiRouter.post("/files/upload", upload.single("file"), asyncRoute(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "File is required" });
  const parentId = typeof req.body.parentId === "string" && req.body.parentId ? req.body.parentId : null;
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.userId } });
  if (user.storageUsed + BigInt(req.file.size) > user.storageQuota) return res.status(413).json({ error: "Storage quota exceeded" });
  if (parentId) {
    const parent = await prisma.cloudFile.findFirst({ where: { id: parentId, userId: req.userId, isFolder: true, deletedAt: null } });
    if (!parent) return res.status(404).json({ error: "Parent folder not found" });
  }
  const relative = path.join(user.id, `${randomBytes(16).toString("hex")}-${req.file.originalname}`);
  const diskPath = path.join(storageRoot, relative);
  await mkdir(path.dirname(diskPath), { recursive: true });
  await writeFile(diskPath, req.file.buffer);
  const sha = createHash("sha256").update(req.file.buffer).digest("hex");
  const file = await prisma.cloudFile.create({ data: { userId: user.id, parentId, name: req.file.originalname, mimeType: req.file.mimetype, size: BigInt(req.file.size), sha256: sha, diskPath } });
  await prisma.user.update({ where: { id: user.id }, data: { storageUsed: { increment: BigInt(req.file.size) } } });
  res.status(201).json(jsonSafe(file));
}));

apiRouter.get("/files/:id/download", asyncRoute(async (req, res) => {
  const file = await prisma.cloudFile.findFirst({ where: { id: routeParam(req, "id"), userId: req.userId, isFolder: false, deletedAt: null } });
  if (!file?.diskPath) return res.status(404).json({ error: "File not found" });
  res.download(file.diskPath, file.name);
}));

apiRouter.delete("/files/:id", asyncRoute(async (req, res) => {
  const file = await prisma.cloudFile.findFirst({ where: { id: routeParam(req, "id"), userId: req.userId, deletedAt: null } });
  if (!file) return res.status(404).json({ error: "File not found" });
  await prisma.cloudFile.update({ where: { id: file.id }, data: { deletedAt: new Date() } });
  await prisma.user.update({ where: { id: req.userId }, data: { storageUsed: { decrement: file.size } } });
  res.status(204).send();
}));

apiRouter.post("/files/:id/recover", asyncRoute(async (req, res) => {
  const file = await prisma.cloudFile.findFirst({ where: { id: routeParam(req, "id"), userId: req.userId, deletedAt: { not: null } } });
  if (!file) return res.status(404).json({ error: "Deleted file not found" });
  await prisma.cloudFile.update({ where: { id: file.id }, data: { deletedAt: null } });
  await prisma.user.update({ where: { id: req.userId }, data: { storageUsed: { increment: file.size } } });
  res.json(jsonSafe(file));
}));

apiRouter.get("/backups", asyncRoute(async (req, res) => {
  const backups = await prisma.backup.findMany({ where: { userId: req.userId }, orderBy: { createdAt: "desc" } });
  res.json(jsonSafe(backups));
}));

apiRouter.post("/backups", asyncRoute(async (req, res) => {
  const input = z.object({ name: z.string().trim().min(1).max(100).optional(), description: z.string().max(500).optional() }).parse(req.body);
  const files = await prisma.cloudFile.findMany({ where: { userId: req.userId, isFolder: false, deletedAt: null } });
  const backupDir = path.join(storageRoot, "backups", req.userId!);
  await mkdir(backupDir, { recursive: true });
  const manifest: any[] = [];
  for (const file of files) {
    if (!file.diskPath) continue;
    try {
      const bytes = await readFile(file.diskPath);
      const objectName = `${manifest.length}-${file.id}`;
      await writeFile(path.join(backupDir, objectName), bytes);
      manifest.push({ id: file.id, name: file.name, parentId: file.parentId, mimeType: file.mimeType, sha256: file.sha256, objectName });
    } catch { /* Skip files missing from local storage. */ }
  }
  const backupId = randomBytes(16).toString("hex");
  const diskPath = path.join(backupDir, `${backupId}.json`);
  await writeFile(diskPath, JSON.stringify({ version: 1, createdAt: new Date().toISOString(), files: manifest }, null, 2));
  const bytes = await readFile(diskPath);
  const sha = createHash("sha256").update(bytes).digest("hex");
  const backup = await prisma.backup.create({ data: { userId: req.userId!, name: input.name || `Backup ${new Date().toISOString()}`, description: input.description, diskPath, size: BigInt(bytes.length), sha256: sha } });
  res.status(201).json(jsonSafe(backup));
}));

apiRouter.get("/backups/:id/download", asyncRoute(async (req, res) => {
  const backup = await prisma.backup.findFirst({ where: { id: routeParam(req, "id"), userId: req.userId } });
  if (!backup) return res.status(404).json({ error: "Backup not found" });
  res.download(backup.diskPath, `${backup.name}.json`);
}));

apiRouter.post("/backups/:id/restore", asyncRoute(async (req, res) => {
  const backup = await prisma.backup.findFirst({ where: { id: routeParam(req, "id"), userId: req.userId } });
  if (!backup) return res.status(404).json({ error: "Backup not found" });
  const bytes = await readFile(backup.diskPath);
  if (createHash("sha256").update(bytes).digest("hex") !== backup.sha256) return res.status(409).json({ error: "Backup integrity check failed" });
  const manifest = JSON.parse(bytes.toString()) as { files: Array<{ name: string; parentId: string | null; mimeType: string | null; sha256: string | null; objectName: string }> };
  let restored = 0;
  for (const item of manifest.files) {
    const source = path.join(path.dirname(backup.diskPath), item.objectName);
    try {
      const content = await readFile(source);
      const dest = path.join(storageRoot, req.userId!, `${randomBytes(16).toString("hex")}-${item.name}`);
      await mkdir(path.dirname(dest), { recursive: true });
      await writeFile(dest, content);
      await prisma.cloudFile.create({ data: { userId: req.userId!, name: item.name, parentId: item.parentId, mimeType: item.mimeType, size: BigInt(content.length), sha256: item.sha256, diskPath: dest } });
      restored++;
    } catch { /* Skip missing object in corrupt backup. */ }
  }
  res.json({ restored, integrity: "verified" });
}));

apiRouter.get("/sync", asyncRoute(async (req, res) => {
  const items = await prisma.syncItem.findMany({ where: { userId: req.userId, deletedAt: null }, orderBy: { updatedAt: "desc" } });
  res.json(jsonSafe(items));
}));

apiRouter.put("/sync/:key", asyncRoute(async (req, res) => {
  const input = z.object({ value: z.unknown(), revision: z.number().int().positive().optional(), deviceId: z.string().optional() }).parse(req.body);
  const key = routeParam(req, "key");
  const existing = await prisma.syncItem.findUnique({ where: { userId_key: { userId: req.userId!, key } } });
  if (existing && input.revision && input.revision !== existing.revision) {
    return res.status(409).json({ error: "Revision conflict", current: jsonSafe(existing), yourRevision: input.revision });
  }
  const revision = (existing?.revision || 0) + 1;
  const item = await prisma.syncItem.upsert({
    where: { userId_key: { userId: req.userId!, key } },
    update: { value: input.value as any, revision, deletedAt: null },
    create: { userId: req.userId!, key, value: input.value as any, revision }
  });
  await prisma.syncChange.create({ data: { itemId: item.id, deviceId: input.deviceId, revision, value: input.value as any } });
  res.json(jsonSafe(item));
}));

apiRouter.get("/sync/:key/history", asyncRoute(async (req, res) => {
  const key = routeParam(req, "key");
  const item = await prisma.syncItem.findUnique({ where: { userId_key: { userId: req.userId!, key } } });
  if (!item) return res.status(404).json({ error: "Sync key not found" });
  const changes = await prisma.syncChange.findMany({ where: { itemId: item.id }, orderBy: { createdAt: "desc" } });
  res.json(jsonSafe(changes));
}));

apiRouter.delete("/sync/:key", asyncRoute(async (req, res) => {
  await prisma.syncItem.updateMany({ where: { userId: req.userId, key: routeParam(req, "key") }, data: { deletedAt: new Date(), revision: { increment: 1 } } });
  res.status(204).send();
}));

apiRouter.get("/push/public-key", (_req, res) => res.json({ publicKey: getPushPublicKey(), configured: isPushConfigured() }));

apiRouter.post("/push/subscriptions", asyncRoute(async (req, res) => {
  const input = z.object({ endpoint: z.string().url(), keys: z.object({ p256dh: z.string(), auth: z.string() }), deviceId: z.string().optional() }).parse(req.body);
  const subscription = await prisma.pushSubscription.upsert({
    where: { endpoint: input.endpoint },
    update: { p256dh: input.keys.p256dh, auth: input.keys.auth, deviceId: input.deviceId },
    create: { userId: req.userId!, endpoint: input.endpoint, p256dh: input.keys.p256dh, auth: input.keys.auth, deviceId: input.deviceId }
  });
  res.status(201).json(jsonSafe(subscription));
}));

apiRouter.post("/push/test", asyncRoute(async (req, res) => {
  if (!isPushConfigured()) return res.status(503).json({ error: "VAPID push credentials are not configured" });
  const subscriptions = await prisma.pushSubscription.findMany({ where: { userId: req.userId } });
  await Promise.allSettled(subscriptions.map(s => sendPush(s, { title: "iDroid Cloud", body: "Push notification test", data: { type: "test" } })));
  await prisma.notification.create({ data: { userId: req.userId!, title: "iDroid Cloud", body: "Push notification test", data: { type: "test" } } });
  res.json({ deliveredTo: subscriptions.length });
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
  const apps = await prisma.storeApp.findMany({ where: { published: true }, orderBy: { updatedAt: "desc" } });
  res.json(jsonSafe(apps));
}));

apiRouter.get("/store/apps/:slug", asyncRoute(async (req, res) => {
  const app = await prisma.storeApp.findUnique({ where: { slug: routeParam(req, "slug") } });
  if (!app?.published) return res.status(404).json({ error: "App not found" });
  res.json(jsonSafe(app));
}));

apiRouter.post("/store/apps", asyncRoute(async (req, res) => {
  const input = z.object({ slug: z.string().regex(/^[a-z0-9-]+$/), name: z.string().trim().min(1).max(100), description: z.string().min(1).max(5000), version: z.string().default("1.0.0"), iconUrl: z.string().url().optional(), published: z.boolean().default(false) }).parse(req.body);
  const app = await prisma.storeApp.create({ data: { ownerId: req.userId!, ...input } });
  res.status(201).json(jsonSafe(app));
}));

apiRouter.post("/store/apps/:slug/package", upload.single("package"), asyncRoute(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Package is required" });
  const app = await prisma.storeApp.findUnique({ where: { slug: routeParam(req, "slug") } });
  if (!app || app.ownerId !== req.userId) return res.status(404).json({ error: "App not found" });
  const dir = path.join(storageRoot, "packages");
  await mkdir(dir, { recursive: true });
  const diskPath = path.join(dir, `${app.slug}-${app.version}-${randomBytes(8).toString("hex")}`);
  await writeFile(diskPath, req.file.buffer);
  const sha = createHash("sha256").update(req.file.buffer).digest("hex");
  const updated = await prisma.storeApp.update({ where: { id: app.id }, data: { packagePath: diskPath, packageSha: sha, size: BigInt(req.file.size) } });
  res.json(jsonSafe(updated));
}));

apiRouter.get("/store/apps/:slug/download", asyncRoute(async (req, res) => {
  const app = await prisma.storeApp.findUnique({ where: { slug: routeParam(req, "slug") } });
  if (!app?.published || !app.packagePath) return res.status(404).json({ error: "Package not found" });
  res.download(app.packagePath, `${app.slug}-${app.version}.package`);
}));
