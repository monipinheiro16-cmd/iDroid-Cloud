import { randomBytes } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { sha256 } from "../src/lib/auth.js";

process.env.JWT_SECRET ??= randomBytes(48).toString("base64url");
process.env.APP_URL ??= "http://localhost:5173";
process.env.AUTH_RATE_LIMIT_MAX = "100";

const app = createApp();
const createdUserIds: string[] = [];
const storageRoot = path.resolve(process.env.STORAGE_DIR || "./storage");

async function createAccount() {
  const email = `ecosystem-${randomBytes(8).toString("hex")}@example.test`;
  const response = await request(app).post("/api/auth/register").send({
    email,
    password: "A-strong-test-password-2026",
    displayName: "Integration Test"
  });
  expect(response.status).toBe(201);
  expect(response.body.user.passwordHash).toBeUndefined();
  createdUserIds.push(response.body.user.id);
  return response.body as {
    user: { id: string };
    accessToken: string;
    refreshToken: string;
  };
}

afterAll(async () => {
  const users = await prisma.user.findMany({
    where: { id: { in: createdUserIds } },
    select: { id: true, apps: { select: { id: true } } }
  });
  for (const user of users) {
    await rm(path.join(storageRoot, user.id), { recursive: true, force: true });
    for (const storeApp of user.apps) {
      await rm(path.join(storageRoot, "packages", storeApp.id), { recursive: true, force: true });
    }
    await rm(path.join(storageRoot, "backups", user.id), { recursive: true, force: true });
  }
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
});

describe("account and session security", () => {
  it("rotates refresh tokens and revokes access when the session is removed", async () => {
    const account = await createAccount();
    const refreshed = await request(app).post("/api/auth/refresh").send({ refreshToken: account.refreshToken });
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.refreshToken).not.toBe(account.refreshToken);

    const replay = await request(app).post("/api/auth/refresh").send({ refreshToken: account.refreshToken });
    expect(replay.status).toBe(401);

    const sessions = await request(app).get("/api/sessions").set("Authorization", `Bearer ${refreshed.body.accessToken}`);
    expect(sessions.status).toBe(200);
    expect(sessions.body).toHaveLength(1);
    const revoked = await request(app).delete(`/api/sessions/${sessions.body[0].id}`)
      .set("Authorization", `Bearer ${refreshed.body.accessToken}`);
    expect(revoked.status).toBe(204);

    const invalidatedAccess = await request(app).get("/api/account")
      .set("Authorization", `Bearer ${refreshed.body.accessToken}`);
    expect(invalidatedAccess.status).toBe(401);
  });

  it("does not accept bearer credentials in query strings", async () => {
    const account = await createAccount();
    const response = await request(app).get(`/api/account?token=${account.accessToken}`);
    expect(response.status).toBe(401);
  });

  it("consumes password reset tokens once and invalidates every session", async () => {
    const account = await createAccount();
    const rawToken = randomBytes(32).toString("hex");
    await prisma.token.create({
      data: {
        userId: account.user.id,
        type: "password_reset",
        valueHash: sha256(rawToken),
        expiresAt: new Date(Date.now() + 60_000)
      }
    });

    const reset = await request(app).post("/api/auth/reset-password").send({
      token: rawToken,
      password: "A-different-test-password-2026"
    });
    expect(reset.status).toBe(200);
    const replay = await request(app).post("/api/auth/reset-password").send({
      token: rawToken,
      password: "Another-test-password-2026"
    });
    expect(replay.status).toBe(400);

    const invalidated = await request(app).get("/api/account")
      .set("Authorization", `Bearer ${account.accessToken}`);
    expect(invalidated.status).toBe(401);
  });
});

describe("cloud storage, sync and store", () => {
  it("keeps uploaded content inside storage, checks ownership and supports recovery", async () => {
    const account = await createAccount();
    const otherAccount = await createAccount();
    const content = Buffer.from("cloud upload integration");
    const uploaded = await request(app).post("/api/files/upload")
      .set("Authorization", `Bearer ${account.accessToken}`)
      .attach("file", content, { filename: "../../outside.txt", contentType: "text/plain" });
    expect(uploaded.status).toBe(201);
    expect(uploaded.body.name).toBe("outside.txt");
    const stored = await prisma.cloudFile.findUniqueOrThrow({ where: { id: uploaded.body.id } });
    expect(path.relative(storageRoot, stored.diskPath!).startsWith("..")).toBe(false);
    expect(uploaded.body.diskPath).toBeUndefined();

    const download = await request(app).get(`/api/files/${uploaded.body.id}/download`)
      .set("Authorization", `Bearer ${account.accessToken}`);
    expect(download.status).toBe(200);
    expect(download.body).toEqual(content);

    const crossAccount = await request(app).get(`/api/files/${uploaded.body.id}/download`)
      .set("Authorization", `Bearer ${otherAccount.accessToken}`);
    expect(crossAccount.status).toBe(404);

    const removed = await request(app).delete(`/api/files/${uploaded.body.id}`)
      .set("Authorization", `Bearer ${account.accessToken}`);
    expect(removed.status).toBe(204);
    const trash = await request(app).get("/api/files?trashed=true")
      .set("Authorization", `Bearer ${account.accessToken}`);
    expect(trash.body.map((file: { id: string }) => file.id)).toContain(uploaded.body.id);
    const recovered = await request(app).post(`/api/files/${uploaded.body.id}/recover`)
      .set("Authorization", `Bearer ${account.accessToken}`);
    expect(recovered.status).toBe(200);
  });

  it("requires the current revision when synchronizing and records history", async () => {
    const account = await createAccount();
    const auth = { Authorization: `Bearer ${account.accessToken}` };
    const created = await request(app).put("/api/sync/settings")
      .set(auth).send({ value: { theme: "dark" } });
    expect(created.status).toBe(200);
    expect(created.body.revision).toBe(1);

    const updated = await request(app).put("/api/sync/settings")
      .set(auth).send({ value: { theme: "light" }, revision: 1 });
    expect(updated.status).toBe(200);
    expect(updated.body.revision).toBe(2);

    const conflict = await request(app).put("/api/sync/settings")
      .set(auth).send({ value: { theme: "stale" }, revision: 1 });
    expect(conflict.status).toBe(409);

    const history = await request(app).get("/api/sync/settings/history").set(auth);
    expect(history.status).toBe(200);
    expect(history.body).toHaveLength(2);
  });

  it("creates and restores a nested backup only after validating its manifest and objects", async () => {
    const account = await createAccount();
    const auth = { Authorization: `Bearer ${account.accessToken}` };
    const folder = await request(app).post("/api/files/folders").set(auth).send({ name: "Documents" });
    expect(folder.status).toBe(201);
    const uploaded = await request(app).post("/api/files/upload").set(auth)
      .field("parentId", folder.body.id)
      .attach("file", Buffer.from("backup payload"), { filename: "notes.txt" });
    expect(uploaded.status).toBe(201);

    const created = await request(app).post("/api/backups").set(auth).send({ name: "Integration backup" });
    expect(created.status).toBe(201);
    expect(created.body.diskPath).toBeUndefined();
    expect(Number(created.body.size)).toBeGreaterThan(0);

    await request(app).delete(`/api/files/${uploaded.body.id}`).set(auth);
    await request(app).delete(`/api/files/${folder.body.id}`).set(auth);
    const restored = await request(app).post(`/api/backups/${created.body.id}/restore`).set(auth);
    expect(restored.status).toBe(200);
    expect(restored.body).toEqual({ restored: 1, integrity: "verified" });

    const root = await request(app).get("/api/files").set(auth);
    const restoredFolder = root.body.find((file: { name: string; id: string }) => file.name === "Documents");
    expect(restoredFolder).toBeDefined();
    const children = await request(app).get(`/api/files?parentId=${restoredFolder.id}`).set(auth);
    expect(children.body.map((file: { name: string }) => file.name)).toContain("notes.txt");
  });

  it("stores versioned app packages at generated paths and verifies package hashes", async () => {
    const account = await createAccount();
    const auth = { Authorization: `Bearer ${account.accessToken}` };
    const appRecord = await request(app).post("/api/store/apps").set(auth).send({
      slug: `test-${randomBytes(4).toString("hex")}`,
      name: "Integration Package",
      description: "Package storage integration test",
      version: "1.0.0",
      published: false
    });
    expect(appRecord.status).toBe(201);

    const packageBytes = Buffer.from("app package fixture");
    const upload = await request(app).post(`/api/store/apps/${appRecord.body.slug}/package`)
      .set(auth).field("version", "1.0.0")
      .attach("package", packageBytes, { filename: "../package.bin" });
    expect(upload.status).toBe(200);
    const storedApp = await prisma.storeApp.findUniqueOrThrow({ where: { id: appRecord.body.id } });
    expect(path.relative(storageRoot, storedApp.packagePath!).startsWith("..")).toBe(false);
    expect(upload.body.packagePath).toBeUndefined();

    const published = await request(app).patch(`/api/store/apps/${appRecord.body.slug}`)
      .set(auth).send({ published: true });
    expect(published.status).toBe(200);
    const download = await request(app).get(`/api/store/apps/${appRecord.body.slug}/versions/1.0.0/download`).set(auth);
    expect(download.status).toBe(200);
    expect(download.body).toEqual(packageBytes);
    const versions = await request(app).get(`/api/store/apps/${appRecord.body.slug}/versions`).set(auth);
    expect(versions.body.map((version: { version: string }) => version.version)).toContain("1.0.0");
    await writeFile(storedApp.packagePath!, Buffer.from("tampered"));
    const corrupted = await request(app).get(`/api/store/apps/${appRecord.body.slug}/versions/1.0.0/download`).set(auth);
    expect(corrupted.status).toBe(409);
  });
});
