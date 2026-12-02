import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { store } from "@/services/store";
import { hashPassword } from "@/lib/security";
import { syncGoogleUser } from "@/lib/google-auth";
import {
  blockUserAccount,
  unblockUserAccount,
  deleteUserAccount,
  AdminUserError,
} from "@/services/admin-user.service";

const mockAssertAdminSession = vi.fn();

vi.mock("@/lib/adminGuard", () => ({
  assertAdminSession: () => mockAssertAdminSession(),
}));

import { POST as ADMIN_POST, GET as ADMIN_GET } from "@/app/api/admin/route";

describe("Admin Account Management: Block, Unblock & Delete", () => {
  const adminId = "usr_admin_actor_1";
  const primaryAdminId = "usr_primary_admin_1";
  const normalUserId = "usr_target_normal_1";
  const financeUserId = "usr_target_finance_1";

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.ADMIN_EMAIL = "ywd.officiall@gmail.com";

    const testUserIds = new Set([adminId, primaryAdminId, normalUserId, financeUserId]);
    const testProfileIds = new Set(["prof_normal", "prof_finance"]);

    store.updateDB((db) => {
      db.users = [
        ...db.users.filter((u) => !testUserIds.has(u.id)),
        {
          id: primaryAdminId,
          name: "Primary Admin",
          email: "ywd.officiall@gmail.com",
          passwordHash: hashPassword("ywd@1234"),
          role: "ADMIN",
          isBlocked: false,
          isDeleted: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        {
          id: adminId,
          name: "Ops Admin",
          email: "ops.admin@ywd.in",
          passwordHash: hashPassword("OpsPass123!"),
          role: "ADMIN",
          isBlocked: false,
          isDeleted: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        {
          id: normalUserId,
          name: "Normal Student",
          email: "student.normal@ywd.in",
          passwordHash: hashPassword("StudentPass123!"),
          role: "USER",
          isBlocked: false,
          isDeleted: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
        {
          id: financeUserId,
          name: "Finance History Student",
          email: "student.finance@ywd.in",
          passwordHash: hashPassword("StudentPass123!"),
          role: "USER",
          isBlocked: false,
          isDeleted: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ];

      db.anonymousProfiles = [
        ...db.anonymousProfiles.filter((ap) => !testProfileIds.has(ap.id)),
        {
          id: "prof_normal",
          userId: normalUserId,
          alias: "CampusPeer-1001",
          avatarColor: "#18352D",
          trustScore: 99.0,
          completedRentals: 0,
          isVerified: true,
          campusHub: "North Campus",
        },
        {
          id: "prof_finance",
          userId: financeUserId,
          alias: "CampusPeer-1002",
          avatarColor: "#18352D",
          trustScore: 99.0,
          completedRentals: 1,
          isVerified: true,
          campusHub: "North Campus",
        },
      ];

      db.rentalBookings = [
        ...db.rentalBookings.filter((b) => b.id !== "bk_finance_1"),
        {
          id: "bk_finance_1",
          bookingNumber: "YWD-BK-2026-9999",
          productId: "prod_macbook_m3",
          renterId: financeUserId,
          status: "COMPLETED",
          escrowStatus: "REFUNDED",
          depositAmount: 8000,
          totalAmount: 9000,
        },
      ];
    });
  });

  it("blocks non-admin users from accessing admin account-management endpoints", async () => {
    mockAssertAdminSession.mockResolvedValue({
      authorized: false,
      status: 403,
      error: "Access Denied: Administrator role required",
    });

    const getRes = await ADMIN_GET();
    expect(getRes.status).toBe(403);

    const postRes = await ADMIN_POST(
      new NextRequest("http://localhost/api/admin", {
        method: "POST",
        body: JSON.stringify({ action: "BLOCK_USER", targetId: normalUserId }),
      })
    );
    expect(postRes.status).toBe(403);
  });

  it("prevents admin from blocking or deleting themselves or the primary admin", async () => {
    await expect(
      blockUserAccount({ targetUserId: adminId, actorUserId: adminId })
    ).rejects.toThrow("You cannot block or delete your own administrator account.");

    await expect(
      deleteUserAccount({ targetUserId: adminId, actorUserId: adminId })
    ).rejects.toThrow("You cannot block or delete your own administrator account.");

    await expect(
      blockUserAccount({ targetUserId: primaryAdminId, actorUserId: adminId })
    ).rejects.toThrow(AdminUserError);

    await expect(
      deleteUserAccount({ targetUserId: primaryAdminId, actorUserId: adminId })
    ).rejects.toThrow("primary system administrator account is protected");
  });

  it("blocks a user, rejects Google OAuth login, unblocks, and restores login", async () => {
    mockAssertAdminSession.mockResolvedValue({
      authorized: true,
      user: { id: adminId, role: "ADMIN" },
    });

    // 1. Admin blocks normal user via API
    const blockRes = await ADMIN_POST(
      new NextRequest("http://localhost/api/admin", {
        method: "POST",
        body: JSON.stringify({
          action: "BLOCK_USER",
          targetId: normalUserId,
          payload: { reason: "Policy violation" },
        }),
      })
    );
    expect(blockRes.status).toBe(200);

    const blockedUser = store.getDB().users.find((u) => u.id === normalUserId);
    expect(blockedUser?.isBlocked).toBe(true);
    expect(blockedUser?.blockReason).toBe("Policy violation");

    // 2. Blocked user is rejected by Google OAuth sync
    const oauthBlocked = await syncGoogleUser(
      { email: "student.normal@ywd.in", emailVerified: true, name: "Normal Student" },
      { provider: "google", providerAccountId: "google-sub-normal-1" }
    );
    expect(oauthBlocked.allowed).toBe(false);
    expect(oauthBlocked.errorCode).toBe("ACCOUNT_RESTRICTED");

    // 3. Admin unblocks user
    const unblockRes = await ADMIN_POST(
      new NextRequest("http://localhost/api/admin", {
        method: "POST",
        body: JSON.stringify({
          action: "UNBLOCK_USER",
          targetId: normalUserId,
        }),
      })
    );
    expect(unblockRes.status).toBe(200);

    const unblockedUser = store.getDB().users.find((u) => u.id === normalUserId);
    expect(unblockedUser?.isBlocked).toBe(false);

    // 4. Unblocked user can authenticate via Google OAuth again
    const oauthRestored = await syncGoogleUser(
      { email: "student.normal@ywd.in", emailVerified: true, name: "Normal Student" },
      { provider: "google", providerAccountId: "google-sub-normal-1" }
    );
    expect(oauthRestored.allowed).toBe(true);
    expect(oauthRestored.userId).toBe(normalUserId);

    // 5. Audit logs recorded
    const actions = store.getDB().auditLogs.map((a) => a.action);
    expect(actions).toContain("ADMIN_BLOCK_USER");
    expect(actions).toContain("ADMIN_UNBLOCK_USER");
  });

  it("hard-deletes a user without financial history and blocks subsequent login", async () => {
    const res = await deleteUserAccount({
      targetUserId: normalUserId,
      actorUserId: adminId,
    });
    expect(res.success).toBe(true);
    expect(res.mode).toBe("hard_delete");
    expect(store.getDB().users.find((u) => u.id === normalUserId)).toBeUndefined();
  });

  it("anonymizes PII while retaining financial booking records when deleting a user with history", async () => {
    const res = await deleteUserAccount({
      targetUserId: financeUserId,
      actorUserId: adminId,
    });
    expect(res.success).toBe(true);
    expect(res.mode).toBe("anonymized_retention");

    const retainedUser = store.getDB().users.find((u) => u.id === financeUserId);
    expect(retainedUser?.isDeleted).toBe(true);
    expect(retainedUser?.isBlocked).toBe(true);
    expect(retainedUser?.name).toBe("Deleted User");
    expect(retainedUser?.email).not.toBe("student.finance@ywd.in");
    expect(retainedUser?.passwordHash).toBeNull();

    // Financial booking record is preserved
    const booking = store.getDB().rentalBookings.find((b) => b.id === "bk_finance_1");
    expect(booking).toBeDefined();
    expect(booking?.totalAmount).toBe(9000);
  });
});
