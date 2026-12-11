import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  console.log("iDroid Cloud seed: no credentials or demo-only records are created.");
  console.log("Use POST /api/auth/register to create the first account.");
}

main().finally(() => prisma.$disconnect());
