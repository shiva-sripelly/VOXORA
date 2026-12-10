import { AudioLines, UserRound } from "lucide-react";
import type { TranscriptEntry } from "./api";

export type ConversationEntry = TranscriptEntry & {
  action?: string;
  sources?: { document_id: number; title: string }[];
  degraded?: boolean;
};

export function Transcript({ entries }: { entries: ConversationEntry[] }) {
  return (
    <ol className="conversation-list" aria-label="Conversation transcript">
      {entries.map((entry, index) => {
        const caller = entry.role === "caller";
        return (
          <li
            key={index}
            className={
              caller
                ? "conversation-message conversation-message--caller"
                : "conversation-message"
            }
          >
            <span className="conversation-speaker">
              {caller ? (
                <UserRound size={14} aria-hidden />
              ) : (
                <AudioLines size={14} aria-hidden />
              )}
              {caller
                ? "Caller"
                : entry.role === "agent"
                  ? "Receptionist"
                  : "Transcript entry"}
            </span>
            <p>{entry.text}</p>
            {entry.action && <small>{entry.action}</small>}
            {entry.sources && entry.sources.length > 0 && (
              <small>
                Sources consulted ·{" "}
                {entry.sources.map((source) => source.title).join(", ")}
              </small>
            )}
            {entry.degraded && (
              <small role="status">
                This reply used a degraded backend path.
              </small>
            )}
          </li>
        );
      })}
    </ol>
  );
}
