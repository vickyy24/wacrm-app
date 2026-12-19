"use client";

import { useEffect, useState } from "react";
import { createAppDataClient as createClient } from "@/hooks/app-data-client";
import { useAuth } from "@/hooks/use-auth";

/**
 * Count of unread notifications for the current user. Used by the
 * sidebar to surface a badge on the Notifications nav entry.
 */
export function useUnreadNotifications(): number {
  const { accountId } = useAuth();
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!accountId) return;
    const supabase = createClient();
    let cancelled = false;

    const loadCount = async () => {
      // head:true skips fetching rows â€” we only need the `count`
      // supabase-js returns alongside the (empty) response body.
      const { count: unreadCount, error } = await supabase
        .table("notifications")
        .select("*", { count: "exact", head: true })
        .eq("account_id", accountId)
        .is("read_at", null);
      if (cancelled || error) return;
      setCount(unreadCount ?? 0);
    };

    void loadCount();

    const refresh = setInterval(() => void loadCount(), 10_000);

    return () => {
      cancelled = true;
      clearInterval(refresh);
    };
  }, [accountId]);

  return accountId ? count : 0;
}
