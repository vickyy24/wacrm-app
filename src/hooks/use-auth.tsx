"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { DEFAULT_CURRENCY } from "@/lib/currency";
import { recoverApplicationSession } from "@/lib/auth/application-fetch";
import {
  canEditSettings as canEditSettingsFor,
  canManageMembers as canManageMembersFor,
  canSendMessages as canSendMessagesFor,
  isAccountRole,
  type AccountRole,
} from "@/lib/auth/roles";

interface ApplicationUser {
  id: string;
  email: string;
  fullName: string;
  created_at?: string;
}

interface Profile {
  id: string;
  full_name: string | null;
  email: string;
  avatar_url: string | null;
  role: string | null;
  beta_features: string[];
  account_id: string | null;
  account_role: AccountRole | null;
}

interface AccountSummary {
  id: string;
  name: string;
  default_currency: string;
}

export type AccountStatus = "loading" | "ready" | "unlinked" | "error";

interface AuthContextValue {
  user: ApplicationUser | null;
  profile: Profile | null;
  loading: boolean;
  profileLoading: boolean;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  accountStatus: AccountStatus;
  accountStatusDetail: string | null;
  accountId: string | null;
  accountRole: AccountRole | null;
  account: AccountSummary | null;
  defaultCurrency: string;
  isOwner: boolean;
  isAdmin: boolean;
  isAgent: boolean;
  isViewer: boolean;
  canManageMembers: boolean;
  canEditSettings: boolean;
  canSendMessages: boolean;
}

interface ProfileRow {
  id: string;
  full_name: string | null;
  email: string;
  avatar_url: string | null;
  role: string | null;
  beta_features: string[] | null;
  account_id: string | null;
  account_role: string | null;
  account_name: string | null;
  default_currency: string | null;
}

interface ApplicationAuthContextResponse {
  user: ApplicationUser;
  profile: ProfileRow | null;
}

const AuthContext = createContext<AuthContextValue | null>(null);

async function getApplicationContextResponse(): Promise<Response> {
  let response = await fetch("/api/app-auth/context", { cache: "no-store" });
  if (response.status !== 401) return response;
  const result = await recoverApplicationSession();
  if (result === "ready") {
    response = await fetch("/api/app-auth/context", { cache: "no-store" });
  } else if (result === "unavailable") {
    throw new Error("Session refresh is temporarily unavailable");
  }
  return response;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<ApplicationUser | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [account, setAccount] = useState<AccountSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [profileLoading, setProfileLoading] = useState(true);
  const [statusDetail, setStatusDetail] = useState<string | null>(null);

  const fetchProfile = useCallback(async () => {
    setLoading(true);
    setProfileLoading(true);
    setStatusDetail(null);

    try {
      const response = await getApplicationContextResponse();
      if (response.status === 401) {
        setUser(null);
        setProfile(null);
        setAccount(null);
        return;
      }
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(
          typeof body.error === "string"
            ? body.error
            : "Unable to load account context",
        );
      }

      const context = (await response.json()) as ApplicationAuthContextResponse;
      setUser(context.user);

      if (!context.profile) {
        setProfile(null);
        setAccount(null);
        setStatusDetail("No profile found for the signed-in user");
        return;
      }

      const row = context.profile;
      const accountRole = isAccountRole(row.account_role) ? row.account_role : null;
      setProfile({
        id: row.id,
        full_name: row.full_name,
        email: row.email,
        avatar_url: row.avatar_url,
        role: row.role,
        beta_features: row.beta_features ?? [],
        account_id: row.account_id,
        account_role: accountRole,
      });

      setAccount(
        row.account_id && row.account_name
          ? {
              id: row.account_id,
              name: row.account_name,
              default_currency: row.default_currency ?? DEFAULT_CURRENCY,
            }
          : null,
      );

      if (!row.account_id || !accountRole) {
        setStatusDetail("Account membership is incomplete");
      }
    } catch (error) {
      console.error("[AuthProvider] application auth context lookup failed:", error);
      setUser(null);
      setProfile(null);
      setAccount(null);
      setStatusDetail(
        error instanceof Error ? error.message : "Unable to load account context",
      );
    } finally {
      setLoading(false);
      setProfileLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchProfile();
  }, [fetchProfile]);

  useEffect(() => {
    const onExpired = () => {
      setUser(null);
      setProfile(null);
      setAccount(null);
      router.replace("/login?session=expired");
    };
    window.addEventListener("wacrm:session-expired", onExpired);
    return () => window.removeEventListener("wacrm:session-expired", onExpired);
  }, [router]);

  const signOut = useCallback(async () => {
    try {
      const response = await fetch("/api/app-auth/logout", { method: "POST" });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(
          typeof body.error === "string" ? body.error : "Sign out failed",
        );
      }
      setUser(null);
      setProfile(null);
      setAccount(null);
      router.replace("/login");
    } catch (error) {
      console.error("[AuthProvider] application sign out failed:", error);
    }
  }, [router]);

  const refreshProfile = useCallback(async () => {
    if (user) await fetchProfile();
  }, [user, fetchProfile]);

  const derived = useMemo(() => {
    const role = profile?.account_role ?? null;
    return {
      accountRole: role,
      accountId: profile?.account_id ?? null,
      isOwner: role === "owner",
      isAdmin: role === "admin",
      isAgent: role === "agent",
      isViewer: role === "viewer",
      canManageMembers: role ? canManageMembersFor(role) : false,
      canEditSettings: role ? canEditSettingsFor(role) : false,
      canSendMessages: role ? canSendMessagesFor(role) : false,
    };
  }, [profile]);

  const accountStatus: AccountStatus = loading || profileLoading
    ? "loading"
    : statusDetail
      ? "error"
      : user && derived.accountId && derived.accountRole
        ? "ready"
        : "unlinked";

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        loading,
        profileLoading,
        signOut,
        refreshProfile,
        accountStatus,
        accountStatusDetail: statusDetail,
        account,
        defaultCurrency: account?.default_currency ?? DEFAULT_CURRENCY,
        ...derived,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (context) return context;
  return {
    user: null,
    profile: null,
    loading: false,
    profileLoading: false,
    signOut: async () => {
      // This fallback only runs outside AuthProvider, where useRouter is unavailable.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.href = "/login";
    },
    refreshProfile: async () => {},
    accountStatus: "loading",
    accountStatusDetail: null,
    accountId: null,
    accountRole: null,
    account: null,
    defaultCurrency: DEFAULT_CURRENCY,
    isOwner: false,
    isAdmin: false,
    isAgent: false,
    isViewer: false,
    canManageMembers: false,
    canEditSettings: false,
    canSendMessages: false,
  };
}
