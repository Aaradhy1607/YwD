import { describe, it, expect, vi, beforeEach } from "vitest";

const mockSignIn = vi.fn();

vi.mock("next-auth/react", () => ({
  signIn: (...args: any[]) => mockSignIn(...args),
}));

import { loginUser } from "@/services/auth.client";

describe("Manual Credentials Login Client Flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns ok: true when NextAuth credentials signIn succeeds without error", async () => {
    mockSignIn.mockResolvedValue({ ok: true, error: undefined, status: 200, url: "/" });

    const res = await loginUser({
      email: "  ywd.officiall@gmail.com ",
      password: "ywd@1234",
      callbackUrl: "/marketplace",
    });

    expect(mockSignIn).toHaveBeenCalledWith("credentials", {
      redirect: false,
      email: "ywd.officiall@gmail.com",
      password: "ywd@1234",
      callbackUrl: "/marketplace",
    });
    expect(res.ok).toBe(true);
  });

  it("returns ok: false when NextAuth v5 returns ok: true with error: CredentialsSignin", async () => {
    mockSignIn.mockResolvedValue({
      ok: true,
      error: "CredentialsSignin",
      status: 200,
      url: null,
    });

    const res = await loginUser({
      email: "ywd.officiall@gmail.com",
      password: "wrong-password",
    });

    expect(res.ok).toBe(false);
    expect(res.message).toContain("Invalid email or password");
  });
});
