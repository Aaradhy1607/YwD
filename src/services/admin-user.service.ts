import { prisma } from "@/lib/prisma";
import { store } from "@/services/store";
import { logAuditEvent } from "@/lib/security";

export class AdminUserError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "AdminUserError";
    this.status = status;
  }
}

export function isProtectedAdminAccount(
  targetUser: { id: string; email?: string | null; role?: string | null },
  actorUserId: string
): { protected: boolean; reason?: string; status?: number } {
  if (targetUser.id === actorUserId) {
    return {
      protected: true,
      reason: "You cannot block or delete your own administrator account.",
      status: 400,
    };
  }

  const primaryAdminEmail = (process.env.ADMIN_EMAIL || "admin@ywd.in").toLowerCase().trim();
  const targetEmail = (targetUser.email || "").toLowerCase().trim();

  if (
    targetEmail &&
    (targetEmail === primaryAdminEmail || targetEmail === "admin@ywd.in")
  ) {
    return {
      protected: true,
      reason: "The primary system administrator account is protected and cannot be blocked or deleted.",
      status: 403,
    };
  }

  return { protected: false };
}

export async function blockUserAccount(params: {
  targetUserId: string;
  actorUserId: string;
  reason?: string;
  ipAddress?: string | null;
}) {
  const { targetUserId, actorUserId, reason, ipAddress } = params;
  const cleanReason = (reason || "Restricted by platform administrator.").trim().slice(0, 300);
  const now = new Date();

  const isPg = await store.checkPostgres();
  if (isPg) {
    const target = await prisma.user.findUnique({ where: { id: targetUserId } });
    if (!target || target.isDeleted) {
      throw new AdminUserError("User account not found.", 404);
    }

    const guard = isProtectedAdminAccount(target, actorUserId);
    if (guard.protected) {
      throw new AdminUserError(guard.reason!, guard.status || 403);
    }

    const updated = await prisma.$transaction(async (tx) => {
      await tx.session.deleteMany({ where: { userId: targetUserId } });
      return tx.user.update({
        where: { id: targetUserId },
        data: {
          isBlocked: true,
          blockedAt: now,
          blockReason: cleanReason,
          blockedById: actorUserId,
        },
      });
    });

    await logAuditEvent({
      userId: actorUserId,
      action: "ADMIN_BLOCK_USER",
      resource: `user:${targetUserId}`,
      metadata: { targetEmail: target.email, reason: cleanReason },
      ipAddress,
    });

    return {
      success: true,
      user: {
        id: updated.id,
        isBlocked: updated.isBlocked,
        blockedAt: updated.blockedAt?.toISOString() || now.toISOString(),
        blockReason: updated.blockReason,
      },
    };
  }

  // Local store fallback (used in tests / dev without PG)
  let resultUser: any = null;
  let targetEmail = "";
  store.updateDB((db) => {
    const user = db.users.find((u) => u.id === targetUserId && !u.isDeleted);
    if (!user) {
      throw new AdminUserError("User account not found.", 404);
    }
    const guard = isProtectedAdminAccount(user, actorUserId);
    if (guard.protected) {
      throw new AdminUserError(guard.reason!, guard.status || 403);
    }
    targetEmail = user.email;
    user.isBlocked = true;
    user.blockedAt = now.toISOString();
    user.blockReason = cleanReason;
    user.blockedById = actorUserId;
    user.updatedAt = now.toISOString();
    resultUser = user;
  });

  await logAuditEvent({
    userId: actorUserId,
    action: "ADMIN_BLOCK_USER",
    resource: `user:${targetUserId}`,
    metadata: { targetEmail, reason: cleanReason },
    ipAddress,
  });

  return {
    success: true,
    user: {
      id: resultUser.id,
      isBlocked: true,
      blockedAt: resultUser.blockedAt,
      blockReason: resultUser.blockReason,
    },
  };
}

export async function unblockUserAccount(params: {
  targetUserId: string;
  actorUserId: string;
  ipAddress?: string | null;
}) {
  const { targetUserId, actorUserId, ipAddress } = params;
  const now = new Date();

  const isPg = await store.checkPostgres();
  if (isPg) {
    const target = await prisma.user.findUnique({ where: { id: targetUserId } });
    if (!target || target.isDeleted) {
      throw new AdminUserError("User account not found.", 404);
    }

    const updated = await prisma.user.update({
      where: { id: targetUserId },
      data: {
        isBlocked: false,
        blockedAt: null,
        blockReason: null,
        blockedById: null,
      },
    });

    await logAuditEvent({
      userId: actorUserId,
      action: "ADMIN_UNBLOCK_USER",
      resource: `user:${targetUserId}`,
      metadata: { targetEmail: target.email },
      ipAddress,
    });

    return {
      success: true,
      user: {
        id: updated.id,
        isBlocked: updated.isBlocked,
      },
    };
  }

  let targetEmail = "";
  store.updateDB((db) => {
    const user = db.users.find((u) => u.id === targetUserId && !u.isDeleted);
    if (!user) {
      throw new AdminUserError("User account not found.", 404);
    }
    targetEmail = user.email;
    user.isBlocked = false;
    user.blockedAt = null;
    user.blockReason = null;
    user.blockedById = null;
    user.updatedAt = now.toISOString();
  });

  await logAuditEvent({
    userId: actorUserId,
    action: "ADMIN_UNBLOCK_USER",
    resource: `user:${targetUserId}`,
    metadata: { targetEmail },
    ipAddress,
  });

  return {
    success: true,
    user: { id: targetUserId, isBlocked: false },
  };
}

export async function deleteUserAccount(params: {
  targetUserId: string;
  actorUserId: string;
  ipAddress?: string | null;
}) {
  const { targetUserId, actorUserId, ipAddress } = params;
  const now = new Date();

  const isPg = await store.checkPostgres();
  if (isPg) {
    const target = await prisma.user.findUnique({ where: { id: targetUserId } });
    if (!target || target.isDeleted) {
      throw new AdminUserError("User account not found.", 404);
    }

    const guard = isProtectedAdminAccount(target, actorUserId);
    if (guard.protected) {
      throw new AdminUserError(guard.reason!, guard.status || 403);
    }

    const deletionMode = await prisma.$transaction(async (tx) => {
      // Revoke active sessions and OAuth links
      await tx.session.deleteMany({ where: { userId: targetUserId } });
      await tx.account.deleteMany({ where: { userId: targetUserId } });
      await tx.cartItem.deleteMany({ where: { userId: targetUserId } });
      await tx.wishlistItem.deleteMany({ where: { userId: targetUserId } });
      await tx.notification.deleteMany({ where: { userId: targetUserId } });
      await tx.relayMessage.deleteMany({
        where: { OR: [{ senderId: targetUserId }, { receiverId: targetUserId }] },
      });

      // Handle user's product listings safely: delete listings without financial history,
      // unlist/suspend listings that are referenced by bookings, orders, or rentals.
      const userProducts = await tx.product.findMany({
        where: { ownerId: targetUserId },
        include: {
          _count: {
            select: { bookings: true, purchaseOrders: true, rentals: true },
          },
        },
      });

      let hasRetainedProducts = false;
      for (const prod of userProducts) {
        const hasHistory =
          prod._count.bookings > 0 || prod._count.purchaseOrders > 0 || prod._count.rentals > 0;
        if (hasHistory) {
          hasRetainedProducts = true;
          await tx.product.update({
            where: { id: prod.id },
            data: { isAvailable: false, isPaused: true },
          });
        } else {
          await tx.product.delete({ where: { id: prod.id } });
        }
      }

      const [bookingCount, orderCount, disputeCount, rentalCount] = await Promise.all([
        tx.rentalBooking.count({ where: { renterId: targetUserId } }),
        tx.purchaseOrder.count({ where: { buyerId: targetUserId } }),
        tx.dispute.count({ where: { initiatorId: targetUserId } }),
        tx.rental.count({ where: { userId: targetUserId } }),
      ]);

      const mustRetainRecord =
        hasRetainedProducts ||
        bookingCount > 0 ||
        orderCount > 0 ||
        disputeCount > 0 ||
        rentalCount > 0;

      if (mustRetainRecord) {
        // Anonymize PII while preserving financial/transactional integrity
        await tx.user.update({
          where: { id: targetUserId },
          data: {
            name: "Deleted User",
            email: `deleted_${targetUserId}@deleted.ywd.local`,
            passwordHash: null,
            image: null,
            phone: null,
            emailVerified: null,
            isBlocked: true,
            blockedAt: now,
            blockReason: "Account deleted by administrator",
            blockedById: actorUserId,
            isDeleted: true,
            deletedAt: now,
          },
        });

        await tx.anonymousProfile.updateMany({
          where: { userId: targetUserId },
          data: {
            alias: `DeletedUser-${targetUserId.slice(-6)}`,
            bio: null,
            isVerified: false,
          },
        });

        return "anonymized_retention" as const;
      }

      await tx.anonymousProfile.deleteMany({ where: { userId: targetUserId } });
      await tx.user.delete({ where: { id: targetUserId } });
      return "hard_delete" as const;
    });

    await logAuditEvent({
      userId: actorUserId,
      action: "ADMIN_DELETE_USER",
      resource: `user:${targetUserId}`,
      metadata: { targetEmail: target.email, mode: deletionMode },
      ipAddress,
    });

    return { success: true, id: targetUserId, mode: deletionMode };
  }

  // Local store fallback
  let deletionMode: "hard_delete" | "anonymized_retention" = "hard_delete";
  let targetEmail = "";

  store.updateDB((db) => {
    const user = db.users.find((u) => u.id === targetUserId && !u.isDeleted);
    if (!user) {
      throw new AdminUserError("User account not found.", 404);
    }
    const guard = isProtectedAdminAccount(user, actorUserId);
    if (guard.protected) {
      throw new AdminUserError(guard.reason!, guard.status || 403);
    }
    targetEmail = user.email;

    db.cartItems = db.cartItems.filter((c) => c.userId !== targetUserId);
    db.wishlistItems = db.wishlistItems.filter((w) => w.userId !== targetUserId);
    db.notifications = db.notifications.filter((n) => n.userId !== targetUserId);
    db.relayMessages = db.relayMessages.filter(
      (m) => m.senderId !== targetUserId && m.receiverId !== targetUserId
    );

    const hasHistory =
      db.rentalBookings.some((b) => b.renterId === targetUserId) ||
      db.purchaseOrders.some((o) => o.buyerId === targetUserId) ||
      db.disputes.some((d) => d.initiatorId === targetUserId) ||
      db.rentals.some((r) => r.userId === targetUserId);

    const userProducts = db.products.filter((p) => p.ownerId === targetUserId);
    let hasRetainedProducts = false;
    const retainedIds = new Set<string>();
    for (const prod of userProducts) {
      const prodUsed =
        db.rentalBookings.some((b) => b.productId === prod.id) ||
        db.purchaseOrders.some((o) => o.productId === prod.id) ||
        db.rentals.some((r) => r.itemId === prod.id);
      if (prodUsed) {
        hasRetainedProducts = true;
        retainedIds.add(prod.id);
        prod.isAvailable = false;
        prod.isPaused = true;
      }
    }
    db.products = db.products.filter(
      (p) => p.ownerId !== targetUserId || retainedIds.has(p.id)
    );

    if (hasHistory || hasRetainedProducts) {
      deletionMode = "anonymized_retention";
      user.name = "Deleted User";
      user.email = `deleted_${targetUserId}@deleted.ywd.local`;
      user.passwordHash = null;
      user.image = null;
      user.phone = null;
      user.isBlocked = true;
      user.blockedAt = now.toISOString();
      user.blockReason = "Account deleted by administrator";
      user.isDeleted = true;
      user.deletedAt = now.toISOString();

      const prof = db.anonymousProfiles.find((ap) => ap.userId === targetUserId);
      if (prof) {
        prof.alias = `DeletedUser-${targetUserId.slice(-6)}`;
        prof.bio = null;
        prof.isVerified = false;
      }
    } else {
      deletionMode = "hard_delete";
      db.anonymousProfiles = db.anonymousProfiles.filter((ap) => ap.userId !== targetUserId);
      db.users = db.users.filter((u) => u.id !== targetUserId);
    }
  });

  await logAuditEvent({
    userId: actorUserId,
    action: "ADMIN_DELETE_USER",
    resource: `user:${targetUserId}`,
    metadata: { targetEmail, mode: deletionMode },
    ipAddress,
  });

  return { success: true, id: targetUserId, mode: deletionMode };
}
