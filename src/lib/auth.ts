import NextAuth, { CredentialsSignin } from "next-auth";
import Google from "next-auth/providers/google";
import Credentials from "next-auth/providers/credentials";
import { prisma } from "./prisma";
import { store } from "@/services/store";
import { verifyPassword, checkRateLimit, logAuditEvent } from "./security";
import { syncGoogleUser } from "./google-auth";

class AccountRestrictedError extends CredentialsSignin {
  code = "account_restricted";
}

const googleClientId = process.env.AUTH_GOOGLE_ID?.trim() || "";
const googleClientSecret = process.env.AUTH_GOOGLE_SECRET?.trim() || "";

const isGoogleConfigured = Boolean(
  googleClientId &&
  googleClientSecret &&
  !googleClientId.includes("placeholder") &&
  !googleClientSecret.includes("placeholder") &&
  !googleClientId.includes("your-google")
);

export const { handlers, signIn, signOut, auth } = NextAuth({
  trustHost: true,
  pages: {
    signIn: "/login",
    error: "/login",
  },
  providers: [
    ...(isGoogleConfigured
      ? [
        Google({
          clientId: googleClientId,
          clientSecret: googleClientSecret,
        }),
      ]
      : []),
    Credentials({
      id: "credentials",
      name: "Email and Password",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) {
          return null;
        }

        const email = (credentials.email as string).toLowerCase().trim();
        const password = credentials.password as string;

        // Rate limit login attempts per email (max 5 per minute)
        const rateLimit = checkRateLimit(`login_${email}`, 5, 60000);
        if (!rateLimit.allowed) {
          throw new Error("Too many login attempts. Please wait 1 minute before trying again.");
        }

        let user: any = null;
        const isPg = await store.checkPostgres();
        if (isPg) {
          try {
            user = await prisma.user.findUnique({
              where: { email },
              include: { anonymousProfile: true },
            });
          } catch (e) {
            console.warn("[Auth] Postgres lookup failed, checking store fallback:", e);
          }
        }

        if (!user) {
          user = store.getDB().users.find((u) => u.email === email);
        }

        if (!user || user.isDeleted) {
          return null;
        }

        if (user.isBlocked) {
          await logAuditEvent({
            userId: user.id,
            action: "USER_LOGIN_BLOCKED",
            resource: "auth",
            metadata: { email: user.email, provider: "credentials" },
          });
          throw new AccountRestrictedError();
        }

        // Cryptographic password verification
        if (user.passwordHash) {
          const isValid = verifyPassword(password, user.passwordHash);
          if (!isValid) {
            return null;
          }
        } else {
          return null;
        }

        await logAuditEvent({
          userId: user.id,
          action: "USER_LOGIN_SUCCESS",
          resource: "auth",
          metadata: { email: user.email },
        });

        return {
          id: user.id,
          name: user.name,
          email: user.email,
        };
      },
    }),
  ],
  callbacks: {
    async signIn({ user, account, profile }) {
      if (account?.provider === "google") {
        try {
          const result = await syncGoogleUser(
            {
              email: user.email || (profile as any)?.email,
              name: user.name || (profile as any)?.name,
              image: user.image || (profile as any)?.picture,
              emailVerified: (profile as any)?.email_verified,
            },
            {
              provider: account.provider,
              providerAccountId: account.providerAccountId || (profile as any)?.sub || "",
              type: account.type,
              refresh_token: account.refresh_token,
              access_token: account.access_token,
              expires_at: account.expires_at,
              token_type: account.token_type,
              scope: account.scope,
              id_token: account.id_token,
              session_state: account.session_state,
            }
          );

          if (!result.allowed || !result.userId) {
            console.error("[Auth] Google signIn rejected:", {
              errorCode: result.errorCode || "UNKNOWN",
              reason: result.reason || "Sync failed",
            });
            if (result.errorCode === "EMAIL_UNVERIFIED") {
              return "/login?error=GoogleEmailUnverified";
            }
            if (result.errorCode === "ACCOUNT_RESTRICTED") {
              return "/login?error=AccountRestricted";
            }
            if (result.errorCode === "MISSING_EMAIL") {
              return "/login?error=GoogleEmailMissing";
            }
            if (result.errorCode === "DATABASE_SCHEMA_ERROR") {
              const params = new URLSearchParams({ error: "DatabaseSchemaError" });
              if (result.prismaCode) params.set("code", result.prismaCode);
              if (result.failedStep) params.set("step", result.failedStep);
              return `/login?${params.toString()}`;
            }
            if (result.errorCode === "DATABASE_UNAVAILABLE") {
              return "/login?error=DatabaseUnavailable";
            }
            return "/login?error=OAuthSyncError";
          }

          // Bind YwD database user.id so jwt() stores it in token.sub
          user.id = result.userId;
        } catch (err: any) {
          console.error("[Auth] Unexpected error in Google signIn callback:", {
            name: err?.name || "Error",
            message: err?.message || "Unexpected error",
          });
          return "/login?error=OAuthSyncError";
        }
      }
      return true;
    },
    async session({ session, token }) {
      if (session.user && token.sub) {
        const userId = token.sub as string;
        session.user.id = userId;

        let dbUser: any = null;
        const isPg = await store.checkPostgres();
        if (isPg) {
          try {
            dbUser = await prisma.user.findUnique({
              where: { id: userId },
              include: { anonymousProfile: true },
            });
          } catch { }
        }

        if (!dbUser) {
          dbUser = store.getDB().users.find((u) => u.id === userId);
        }

        if (!dbUser || dbUser.isBlocked || dbUser.isDeleted) {
          return null as any;
        }

        (session.user as any).role = dbUser?.role || "USER";

        // Attach anonymous public identity (strips PII from client)
        const profile =
          dbUser?.anonymousProfile ||
          store.getDB().anonymousProfiles.find((p) => p.userId === userId) || null;

        (session.user as any).anonymousProfile = profile;
      }
      return session;
    },
    async jwt({ token, user }) {
      if (user) {
        token.sub = user.id;
      }
      return token;
    },
  },
  session: {
    strategy: "jwt",
    maxAge: 30 * 24 * 60 * 60, // 30 days
    updateAge: 24 * 60 * 60, // Refresh JWT expiry once every 24 hours
  },
  cookies: {
    sessionToken: {
      options: {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        maxAge: 30 * 24 * 60 * 60, // Persist across browser restarts
      },
    },
  },
  secret:
    process.env.AUTH_SECRET ||
    process.env.NEXTAUTH_SECRET ||
    "default_development_secret_32_characters_long",
});
