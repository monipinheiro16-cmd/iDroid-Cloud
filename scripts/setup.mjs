import { randomBytes } from "node:crypto";
import { access, readFile, writeFile } from "node:fs/promises";

const envPath = new URL("../.env", import.meta.url);
try {
  await access(envPath);
  console.log(".env already exists; leaving its values unchanged.");
} catch {
  const password = randomBytes(32).toString("hex");
  const secret = randomBytes(48).toString("base64url");
  const template = await readFile(new URL("../.env.example", import.meta.url), "utf8");
  const env = template
    .replace("POSTGRES_PASSWORD=", `POSTGRES_PASSWORD=${password}`)
    .replace("JWT_SECRET=", `JWT_SECRET=${secret}`)
    .replace("DATABASE_URL=postgresql://idroid:replace-with-generated-password@localhost:5432/idroid_cloud",
      `DATABASE_URL=postgresql://idroid:${password}@localhost:5432/idroid_cloud`);
  await writeFile(envPath, env, { flag: "wx", mode: 0o600 });
  console.log("Created a private .env with newly generated local credentials.");
}
