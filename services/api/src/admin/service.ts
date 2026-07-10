import type { PrismaClient } from "@prisma/client";

/**
 * PRD 4.8/5.12 (VK-33): a singleton row (id=1) backs the platform-wide
 * "pause distributions" switch. getPlatformSettings() upserts on read so
 * the row always exists without a separate seed/migration-data step.
 */
export async function getPlatformSettings(prisma: PrismaClient) {
  return prisma.platformSettings.upsert({
    where: { id: 1 },
    update: {},
    create: { id: 1 },
  });
}

export interface SetDistributionsPausedParams {
  paused: boolean;
  adminUserId: string;
}

export async function setDistributionsPaused(prisma: PrismaClient, params: SetDistributionsPausedParams) {
  const settings = await prisma.platformSettings.upsert({
    where: { id: 1 },
    update: { distributionsPaused: params.paused, updatedBy: params.adminUserId },
    create: { id: 1, distributionsPaused: params.paused, updatedBy: params.adminUserId },
  });

  await prisma.auditLog.create({
    data: {
      actorId: params.adminUserId,
      action: params.paused ? "distributions.paused" : "distributions.resumed",
      targetType: "PlatformSettings",
      // AuditLog.targetId is a UUID column; PlatformSettings' own PK is the
      // integer singleton id=1, so a fixed nil UUID stands in for "the one
      // platform settings row" rather than trying to force an int into a
      // UUID column.
      targetId: "00000000-0000-0000-0000-000000000000",
    },
  });

  return settings;
}

/**
 * PRD 5.12: cross-tournament escalation queue for the admin dashboard —
 * unlike disputes/service.ts's getDisputesByTournament (scoped to one
 * tournament's Disputes tab), this surfaces every escalated dispute
 * platform-wide so an admin doesn't have to know which tournament to look
 * in. "Escalated" per VK-18's classifyVerdict: below the confidence bar
 * or the model itself flagged needsHumanReview.
 */
export async function listEscalatedDisputes(prisma: PrismaClient) {
  return prisma.dispute.findMany({
    where: { status: "escalated" },
    include: {
      match: {
        include: {
          tournament: { select: { id: true, title: true } },
          participantA: { include: { user: { select: { stellarPublicKey: true, displayName: true } } } },
          participantB: { include: { user: { select: { stellarPublicKey: true, displayName: true } } } },
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });
}
