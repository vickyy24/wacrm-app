"use client";

import { useEffect, useRef, useState } from "react";
import { createAppDataClient as createClient } from "@/hooks/app-data-client";
import { fetchAllPages } from "@/lib/supabase/paged-query";

/**
 * Count of conversations with at least one unread inbound message for
 * the current user. Used by the sidebar to surface a green dot on the
 * Inbox nav entry when the user is elsewhere in the app.
 *
 * Lives on its own realtime channel (distinct from the inbox page's
 * "inbox-realtime") so both can coexist without sharing state.
 */
export function useTotalUnread(): number {
  const [total, setTotal] = useState(0);

  const unreadIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;

    const loadUnread = async () => {
      let rows: { id: string }[];
      try {
        rows = await fetchAllPages<{ id: string }>((from, to) =>
          supabase
            .table("conversations")
            .select("id")
            .gt("unread_count", 0)
            .order("id")
            .range(from, to),
        );
      } catch {
        return;
      }
      if (cancelled) return;
      const unreadIds = unreadIdsRef.current;
      unreadIds.clear();
      for (const row of rows) unreadIds.add(row.id);
      setTotal(unreadIds.size);
    };
    void loadUnread();
    const refresh = setInterval(() => void loadUnread(), 10_000);

    return () => {
      cancelled = true;
      clearInterval(refresh);
    };
  }, []);

  return total;
}
