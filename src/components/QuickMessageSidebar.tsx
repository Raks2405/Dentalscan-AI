"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";

type ChatMessage = {
  id: string;
  threadId: string;
  content: string;
  sender: "patient" | "dentist" | string;
  createdAt: string;
  pending?: boolean;
};

type QuickMessageSidebarProps = {
  patientId: string;
};

function formatMessageTime(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export default function QuickMessageSidebar({ patientId }: QuickMessageSidebarProps) {
  // Local chat state.
  const [threadId, setThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const sortedMessages = useMemo(
    () =>
      [...messages].sort(
        (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
      ),
    [messages]
  );

  const refreshThreadMessages = useCallback(async () => {
    // Thread is created lazily on first send, so no fetch before thread id exists.
    if (!threadId) return;
    setIsLoading(true);
    setErrorText(null);
    try {
      const response = await fetch(`/api/messaging?threadId=${encodeURIComponent(threadId)}`, {
        cache: "no-store",
      });
      if (response.status === 404) {
        // Thread may have been deleted/reset locally. Reset client state gracefully.
        setThreadId(null);
        setMessages([]);
        setErrorText(null);
        return;
      }
      const payload = await response.json();
      if (!response.ok || !payload?.ok) {
        throw new Error(payload?.error || "Failed to load messages");
      }
      setMessages(payload.messages || []);
    } catch (err) {
      console.error("Load messages failed:", err);
      setErrorText(err instanceof Error ? err.message : "Failed to load messages");
    } finally {
      setIsLoading(false);
    }
  }, [threadId]);

  useEffect(() => {
    // Reload history whenever thread changes.
    void refreshThreadMessages();
  }, [refreshThreadMessages]);

  const sendMessage = useCallback(async () => {
    // Basic guards for empty input and duplicate clicks.
    const content = draft.trim();
    if (!content || isSending) return;

    // Optimistic message is shown immediately for responsive UX.
    const tempId = `temp-${Date.now()}`;
    const optimistic: ChatMessage = {
      id: tempId,
      threadId: threadId || "pending-thread",
      content,
      sender: "patient",
      createdAt: new Date().toISOString(),
      pending: true,
    };

    setDraft("");
    setErrorText(null);
    setIsSending(true);
    setMessages((prev) => [...prev, optimistic]);

    try {
      let response = await fetch("/api/messaging", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          threadId,
          patientId,
          content,
          sender: "patient",
        }),
      });

      // If a stale thread id causes 404, retry once without thread id so server creates a new thread.
      if (response.status === 404 && threadId) {
        response = await fetch("/api/messaging", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            patientId,
            content,
            sender: "patient",
          }),
        });
      }

      const payload = await response.json();
      if (!response.ok || !payload?.ok) {
        throw new Error(payload?.error || "Failed to send message");
      }

      if (payload.threadId && !threadId) {
        // First successful send returns server-generated thread id.
        setThreadId(payload.threadId);
      }

      // Replace optimistic row with persisted DB row.
      setMessages((prev) =>
        prev.map((msg) => (msg.id === tempId ? payload.message : msg))
      );
    } catch (err) {
      console.error("Send message failed:", err);
      setMessages((prev) => prev.filter((msg) => msg.id !== tempId));
      setDraft((prevDraft) => (prevDraft ? prevDraft : content));
      setErrorText(err instanceof Error ? err.message : "Failed to send message");
    } finally {
      setIsSending(false);
    }
  }, [draft, isSending, patientId, threadId]);

  return (
    <aside className="h-full rounded-2xl border border-zinc-800 bg-zinc-950/80 p-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-white">Quick Message</h3>
        {threadId && <span className="text-[10px] text-zinc-500">Thread: {threadId}</span>}
      </div>

      <div className="mt-3 h-64 overflow-y-auto rounded-lg border border-zinc-800 bg-black/30 p-3">
        {isLoading && <p className="text-xs text-zinc-400">Loading messages...</p>}
        {!isLoading && sortedMessages.length === 0 && (
          <p className="text-xs text-zinc-500">No messages yet. Send one to the clinic.</p>
        )}

        <div className="space-y-2">
          {sortedMessages.map((msg) => {
            const isPatient = msg.sender === "patient";
            return (
              <div
                key={msg.id}
                className={`max-w-[85%] rounded-lg px-3 py-2 text-xs ${
                  isPatient
                    ? "ml-auto bg-blue-600/25 text-blue-100"
                    : "mr-auto bg-zinc-800 text-zinc-100"
                }`}
              >
                <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                <p className="mt-1 text-[10px] text-zinc-400">
                  {msg.pending ? "Sending..." : formatMessageTime(msg.createdAt)}
                </p>
              </div>
            );
          })}
        </div>
      </div>

      {errorText && <p className="mt-2 text-xs text-red-300">{errorText}</p>}

      <div className="mt-3 flex gap-2">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Message your clinic..."
          className="h-20 flex-1 resize-none rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-white outline-none placeholder:text-zinc-500 focus:border-blue-500"
        />
      </div>
      <div className="mt-2 flex items-center justify-between">
        <button
          type="button"
          onClick={() => void refreshThreadMessages()}
          disabled={!threadId || isLoading}
          className="text-xs text-zinc-400 hover:text-zinc-200 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Refresh
        </button>
        <button
          type="button"
          onClick={() => void sendMessage()}
          disabled={!draft.trim() || isSending}
          className="rounded-lg bg-blue-500 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-400 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSending ? "Sending..." : "Send"}
        </button>
      </div>
    </aside>
  );
}
