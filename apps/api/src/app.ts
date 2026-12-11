import express from "express";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { apiRouter } from "./routes/api.js";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(cors({ origin: process.env.CORS_ORIGIN?.split(",") || true, credentials: true }));
  app.use(express.json({ limit: "2mb" }));
  app.use("/api", rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: "draft-7", legacyHeaders: false }));
  app.get("/health", (_req, res) => res.json({ status: "ok", service: "iDroid Cloud", time: new Date().toISOString() }));
  app.use("/api", apiRouter);
  app.use((_req, res) => res.status(404).json({ error: "Not found" }));
  app.use((err: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error(err);
    const status = err.name === "ZodError" ? 400 : (err.status || 500);
    res.status(status).json({ error: err.name === "ZodError" ? "Invalid request data" : (err.message || "Internal server error") });
  });
  return app;
}
