import { describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";

describe("iDroid Cloud API", () => {
  it("reports service health", async () => {
    const response = await request(createApp()).get("/health");
    expect(response.status).toBe(200);
    expect(response.body.status).toBe("ok");
  });

  it("rejects protected routes without an access token", async () => {
    const response = await request(createApp()).get("/api/account");
    expect(response.status).toBe(401);
  });

  it("rejects malformed login input", async () => {
    const response = await request(createApp()).post("/api/auth/login").send({ email: "not-an-email", password: "" });
    expect(response.status).toBe(400);
  });
});
