/**
 * Shared Prisma client helper.
 * Keeps a single Prisma instance in development to avoid creating
 * multiple DB connections during Next.js hot reload.
 *
 * We intentionally use runtime require here because this starter-kit
 * occasionally has local type-export mismatches for @prisma/client.
 */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { PrismaClient } = require("@prisma/client");

declare global {
  // eslint-disable-next-line no-var
  var __dentalscanPrisma: unknown | undefined;
}

const globalForPrisma = globalThis as typeof globalThis & {
  __dentalscanPrisma?: unknown;
};

export const prisma =
  (globalForPrisma.__dentalscanPrisma as
    | { $transaction: unknown }
    | undefined) ?? new PrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.__dentalscanPrisma = prisma;
}

