import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";

const env = { ...process.env };
try {
  const contents = await readFile(new URL("../.env", import.meta.url), "utf8");
  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)\s*$/);
    if (!match || match[1] in env) continue;
    env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
  }
} catch {
  console.error("Missing .env. Run `npm run setup` before starting the Codespaces services.");
  process.exit(1);
}
if (env.CODESPACE_NAME && env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN) {
  env.APP_URL = `https://${env.CODESPACE_NAME}-5173.${env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}`;
}

const commands = [
  ["API", ["run", "dev", "--workspace=apps/api"]],
  ["Web", ["run", "web:dev"]]
];
const children = commands.map(([name, args]) => {
  const child = spawn("npm", args, { stdio: "inherit", env });
  child.on("exit", code => {
    if (code && code !== 0) {
      console.error(`${name} exited with status ${code}.`);
      for (const other of children) if (other !== child) other.kill("SIGTERM");
      process.exitCode = code;
    }
  });
  return child;
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    for (const child of children) child.kill(signal);
  });
}
