import express from "express";
import cors from "cors";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { apiRouter } from "./routes/api.js";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet());
  const allowedOrigins = process.env.CORS_ORIGIN?.split(",").map(origin => origin.trim()).filter(Boolean)
    || ["http://localhost:5173", "http://localhost:8080"];
  app.use(cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
      callback(new Error("Origin is not allowed by CORS"));
    },
    credentials: true
  }));
  app.use(express.json({ limit: "2mb" }));
  app.use("/api", rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: "draft-7", legacyHeaders: false }));
  app.use("/api/auth", rateLimit({
    windowMs: 15 * 60_000,
    limit: Number(process.env.AUTH_RATE_LIMIT_MAX || 10),
    standardHeaders: "draft-7",
    legacyHeaders: false
  }));
  app.get("/health", (_req, res) => res.json({ status: "ok", service: "iDroid Cloud", time: new Date().toISOString() }));
  app.use("/api", apiRouter);
  app.use((_req, res) => res.status(404).json({ error: "Not found" }));
  app.use((err: Error & { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    void _next;
    const status = err.name === "ZodError" ? 400
      : err.name === "MulterError" ? (err.message === "File too large" ? 413 : 400)
      : (err.status || 500);
    console.error("[api] request failed", { name: err.name, status });
    res.status(status).json({
      error: status === 500 ? "Internal server error"
        : err.name === "ZodError" ? "Invalid request data"
        : err.name === "MulterError" ? "Invalid or oversized upload"
        : err.message
    });
  });
  return app;
}
