import { signIn } from "next-auth/react";

export type AuthRole = "buyer" | "seller" | "super_admin";

export interface LoginPayload {
  email: string;
  password: string;
  role?: AuthRole;
  callbackUrl?: string;
}

export interface RegisterPayload {
  name: string;
  email: string;
  password: string;
  confirmPassword: string;
  acceptedTerms: boolean;
  role?: AuthRole;
  callbackUrl?: string;
}

export interface AuthClientResult {
  ok: boolean;
  message: string;
}

export async function loginUser(payload: LoginPayload): Promise<AuthClientResult> {
  try {
    const res = await signIn("credentials", {
      redirect: false,
      email: payload.email.trim(),
      password: payload.password,
      callbackUrl: payload.callbackUrl || "/marketplace",
    });

    if (res?.ok && !res?.error) {
      return { ok: true, message: "Sign in successful. Redirecting..." };
    }

    if (res?.code === "account_restricted") {
      return {
        ok: false,
        message: "Your account has been restricted. Please contact support for assistance.",
      };
    }

    return {
      ok: false,
      message: "Invalid email or password. Please verify your credentials.",
    };
  } catch (err: any) {
    return {
      ok: false,
      message: err?.message || "Authentication failed. Please try again.",
    };
  }
}

export async function registerUser(payload: RegisterPayload): Promise<AuthClientResult> {
  try {
    const res = await fetch("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: payload.name.trim(),
        email: payload.email.trim(),
        password: payload.password,
      }),
    });

    const data = await res.json();
    if (!res.ok) {
      return {
        ok: false,
        message: data?.error || "Registration failed.",
      };
    }

    const loginRes = await signIn("credentials", {
      redirect: false,
      email: payload.email.trim(),
      password: payload.password,
      callbackUrl: payload.callbackUrl || "/marketplace",
    });

    if (loginRes?.ok && !loginRes?.error) {
      return { ok: true, message: "Account created successfully. Redirecting..." };
    }

    return {
      ok: true,
      message: "Account created successfully. Please sign in with your password.",
    };
  } catch (err: any) {
    return {
      ok: false,
      message: err?.message || "Registration failed. Please try again.",
    };
  }
}
