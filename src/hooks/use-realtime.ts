"use client";

import { useEffect, useRef, useCallback, useState } from "react";
import { createAppDataClient } from "@/hooks/app-data-client";
import type { Message, Conversation } from "@/types";

interface RealtimeEvent<T> {
  eventType: "INSERT" | "UPDATE" | "DELETE";
  new: T;
  old: Partial<T>;
}

interface UseRealtimeOptions {
  channelName: string;
  onMessageEvent?: (event: RealtimeEvent<Message>) => void;
  onConversationEvent?: (event: RealtimeEvent<Conversation>) => void;
  enabled?: boolean;
}

const POLL_INTERVAL_MS = 3_000;

export function useRealtime({
  channelName,
  onMessageEvent,
  onConversationEvent,
  enabled = true,
}: UseRealtimeOptions) {
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  const onMessageRef = useRef(onMessageEvent);
  const onConversationRef = useRef(onConversationEvent);
  useEffect(() => {
    onMessageRef.current = onMessageEvent;
    onConversationRef.current = onConversationEvent;
  });

  const unsubscribe = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    setIsConnected(false);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let initialized = false;
    let since = new Date(Date.now() - 2_000).toISOString();
    const seenMessages = new Map<string, Message>();
    const seenConversations = new Map<string, Conversation>();
    const client = createAppDataClient();

    const poll = async () => {
      const cursor = new Date(Date.now() - 1_000).toISOString();
      const [messages, conversations] = await Promise.all([
        client.table("messages").select("*").gt("created_at", since)
          .order("created_at", { ascending: true }).limit(200),
        client.table("conversations").select("*").gt("updated_at", since)
          .order("updated_at", { ascending: true }).limit(500),
      ]);
      if (cancelled) return;
      if (messages.error || conversations.error) {
        setIsConnected(false);
        return;
      }

      const currentMessages = (messages.data ?? []) as Message[];
      const currentConversations = (conversations.data ?? []) as Conversation[];
      if (initialized) {
        for (const message of currentMessages) {
          const previous = seenMessages.get(message.id);
          if (!previous) {
            onMessageRef.current?.({ eventType: "INSERT", new: message, old: {} });
          } else if (JSON.stringify(previous) !== JSON.stringify(message)) {
            onMessageRef.current?.({ eventType: "UPDATE", new: message, old: previous });
          }
        }
      }
      // An unseen row may be a new conversation or an update missed while disconnected.
      // The inbox hydrates unknown conversations with their contact data.
      for (const conversation of currentConversations) {
        const previous = seenConversations.get(conversation.id);
        if (!previous || JSON.stringify(previous) !== JSON.stringify(conversation)) {
          onConversationRef.current?.({ eventType: "UPDATE", new: conversation, old: previous ?? {} });
        }
      }
      for (const row of currentMessages) seenMessages.set(row.id, row);
      for (const row of currentConversations) seenConversations.set(row.id, row);
      while (seenMessages.size > 500) seenMessages.delete(seenMessages.keys().next().value!);
      while (seenConversations.size > 1000) seenConversations.delete(seenConversations.keys().next().value!);
      since = cursor;
      initialized = true;
      setIsConnected(true);
    };

    void poll();
    timerRef.current = setInterval(() => void poll(), POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      if (timerRef.current) clearInterval(timerRef.current);
      timerRef.current = null;
      setIsConnected(false);
    };
  }, [channelName, enabled]);

  return { isConnected, unsubscribe };
}
