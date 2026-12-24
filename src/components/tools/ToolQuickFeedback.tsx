"use client";

import * as React from "react";
import { ThumbsUp, ThumbsDown, Share2, Check, Send, Loader2 } from "lucide-react";
import { useTranslation } from "@/lib/i18n/context";

interface ToolQuickFeedbackProps {
  toolName: string;
}

export function ToolQuickFeedback({ toolName }: ToolQuickFeedbackProps) {
  const { locale } = useTranslation();
  const isId = locale === "id";

  const [vote, setVote] = React.useState<"up" | "down" | null>(null);
  const [note, setNote] = React.useState("");
  const [status, setStatus] = React.useState<"idle" | "sending" | "sent" | "error">("idle");
  const [copied, setCopied] = React.useState(false);

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!vote || status === "sending") return;

    setStatus("sending");
    try {
      const defaultMsg =
        vote === "up"
          ? `[Quick Rating: Helpful 👍] User found ${toolName} helpful.`
          : `[Quick Rating: Needs Improvement 👎] User reported an issue with ${toolName}.`;

      const message = note.trim()
        ? `${vote === "up" ? "👍" : "👎"} ${note.trim()}`
        : defaultMsg;

      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: vote === "up" ? "Quick Feedback (Helpful)" : "Quick Feedback (Issue/Suggestion)",
          tool: toolName,
          message,
          lang: locale,
        }),
      });

      if (!res.ok) throw new Error("Request failed");
      setStatus("sent");
    } catch {
      setStatus("error");
    }
  };

  const handleShare = async () => {
    const shareUrl = typeof window !== "undefined" ? window.location.href : "";
    const shareTitle = `${toolName} — File Tools`;
    const shareText = isId
      ? `Coba ${toolName} gratis langsung di browser (tanpa upload ke server):`
      : `Try ${toolName} for free directly in your browser (no server upload):`;

    if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({ title: shareTitle, text: shareText, url: shareUrl });
        return;
      } catch {
        // User cancelled or share unsupported; fall back to clipboard
      }
    }

    if (typeof navigator !== "undefined" && navigator.clipboard && shareUrl) {
      try {
        await navigator.clipboard.writeText(shareUrl);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      } catch {
        // Ignore clipboard permission errors
      }
    }
  };

  return (
    <div className="mt-8 rounded-xl border border-neutral-200 bg-white/70 p-4 sm:p-5 dark:border-neutral-800 dark:bg-neutral-900/60">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        {/* Left: Quick rating prompt */}
        {status === "sent" ? (
          <div className="flex items-center gap-2 text-sm font-medium text-emerald-600 dark:text-emerald-400">
            <Check className="h-4 w-4 shrink-0" />
            <span>
              {isId
                ? "Terima kasih! Masukan kamu sangat membantu pengembangan tool ini."
                : "Thanks! Your feedback helps us improve this tool."}
            </span>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-xs font-medium text-neutral-600 sm:text-sm dark:text-neutral-300">
              {isId ? "Tool ini membantu?" : "Was this tool helpful?"}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setVote("up");
                  setStatus("idle");
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                  vote === "up"
                    ? "border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                    : "border-neutral-200 bg-neutral-50 text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-300 dark:hover:bg-neutral-700"
                }`}
              >
                <ThumbsUp className="h-3.5 w-3.5" />
                <span>{isId ? "Ya" : "Yes"}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setVote("down");
                  setStatus("idle");
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                  vote === "down"
                    ? "border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300"
                    : "border-neutral-200 bg-neutral-50 text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-300 dark:hover:bg-neutral-700"
                }`}
              >
                <ThumbsDown className="h-3.5 w-3.5" />
                <span>{isId ? "Kurang / Ada Bug" : "Needs work"}</span>
              </button>
            </div>
          </div>
        )}

        {/* Right: 1-click Share button */}
        <button
          type="button"
          onClick={handleShare}
          className="inline-flex items-center justify-center gap-1.5 self-start rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-100 sm:self-auto dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-300 dark:hover:bg-neutral-700"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-emerald-500" />
              <span>{isId ? "Link disalin!" : "Link copied!"}</span>
            </>
          ) : (
            <>
              <Share2 className="h-3.5 w-3.5" />
              <span>{isId ? "Bagikan tool" : "Share tool"}</span>
            </>
          )}
        </button>
      </div>

      {/* Expandable 1-line comment box after clicking 👍 or 👎 */}
      {vote && status !== "sent" && (
        <form onSubmit={handleSubmit} className="mt-3 flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
            placeholder={
              vote === "up"
                ? isId
                  ? "Ada saran fitur lain? (opsional)"
                  : "Any feature requests? (optional)"
                : isId
                ? "Ceritakan kendala atau bug yang kamu alami..."
                : "Tell us what went wrong or what we can improve..."
            }
            className="flex-1 rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-sky-500 focus:outline-none sm:text-sm dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
          />
          <button
            type="submit"
            disabled={status === "sending"}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-sky-500 disabled:opacity-50 sm:text-sm"
          >
            {status === "sending" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            <span>{isId ? "Kirim" : "Send"}</span>
          </button>
        </form>
      )}

      {status === "error" && (
        <p className="mt-2 text-xs text-red-500">
          {isId
            ? "Gagal mengirim feedback saat ini. Coba lagi sebentar ya."
            : "Failed to send feedback right now. Please try again later."}
        </p>
      )}
    </div>
  );
}
