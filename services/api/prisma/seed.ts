import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

/**
 * Minimal dev seed — proves the schema/client wiring end-to-end. A full
 * demo tournament (bracket, matches, a disputed match with an AI verdict)
 * is VK-40's scope, not this one.
 */
async function main(): Promise<void> {
  const organizer = await prisma.user.upsert({
    where: { stellarPublicKey: "GDEMOORGANIZER00000000000000000000000000000000000000000" },
    update: {},
    create: {
      stellarPublicKey: "GDEMOORGANIZER00000000000000000000000000000000000000000",
      displayName: "Demo Organizer",
      role: "organizer",
    },
  });

  const admin = await prisma.user.upsert({
    where: { stellarPublicKey: "GDEMOADMIN000000000000000000000000000000000000000000000" },
    update: {},
    create: {
      stellarPublicKey: "GDEMOADMIN000000000000000000000000000000000000000000000",
      displayName: "Demo Admin",
      role: "admin",
    },
  });

  console.log("Seeded users:", { organizer: organizer.id, admin: admin.id });
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });
