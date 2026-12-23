"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Layers } from "lucide-react";
import type { AgentMessage, AssistantContentBlock, AssistantMessage } from "@/lib/types";
import { useI18n } from "@/lib/i18n";
import type { ActivityPiece, TranscriptRow } from "@/lib/chat-transcript-plan";
import { formatTokens } from "@/lib/subagent-format";
import { formatTurnDuration, summarizeTurnStats, type TurnStats } from "@/lib/turn-stats";

/** Renders one committed message, optionally as a partial/overridden view under its own key prefix. */
export type RenderMessage = (idx: number, options?: { attachRef?: boolean; keyPrefix?: string; messageOverride?: AgentMessage; showTimestamp?: boolean; sourceBlockIndices?: number[] }) => ReactNode;

/** A planned user turn: the user message plus its text and activity segments. */
export type TranscriptGroupRow = Extract<TranscriptRow, { kind: "group" }>;

/** What `renderTranscriptGroupRow` needs from `CommittedTranscript`. */
export interface TranscriptGroupRowContext {
  messages: AgentMessage[];
  renderMessage: RenderMessage;
  /** Render every message of the turn as its own row, nothing folded (the running turn with tool activity shown). */
  flat: boolean;
  compact?: boolean;
  liveStatus?: string | null;
  messageRefs: React.RefObject<(HTMLDivElement | null)[]>;
  visibleRefIndexByMessage: Map<number, number>;
}

function withAssistantBlocks(
  message: AssistantMessage,
  content: AssistantContentBlock[],
  options: { omitUsage?: boolean } = {},
): AssistantMessage {
  const next = { ...message, content };
  if (options.omitUsage) next.usage = undefined;
  return next;
}

interface ProcessDetailsProps {
  messageCount: number;
  toolCallCount: number;
  turnStats?: TurnStats | null;
  compact?: boolean;
  liveStatus?: string | null;
  children: () => ReactNode;
}

function CompactDetails({ liveStatus, messageCount, children }: Pick<ProcessDetailsProps, "liveStatus" | "messageCount" | "children">) {
  const panel = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  // Reveal the panel above the composer on open, not on subsequent updates.
  useEffect(() => { panel.current?.scrollIntoView?.({ block: "nearest" }); }, []);
  useEffect(() => {
    const el = panel.current;
    if (el && liveStatus && follow.current) el.scrollTop = el.scrollHeight;
  }, [liveStatus, messageCount]);
  return (
    <div
      className="process-details-scroll"
      ref={panel}
      tabIndex={0}
      onScroll={({ currentTarget: el }) => {
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 16;
      }}
    >
      {children()}
      {liveStatus && <div className="text-text-muted">{liveStatus}</div>}
    </div>
  );
}

export function ProcessDetailsGroup({ messageCount, toolCallCount, turnStats, compact, liveStatus, children }: ProcessDetailsProps) {
  const { t, tn } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const parts: string[] = [];
  if (liveStatus) parts.push(liveStatus);
  if (messageCount) parts.push(tn("chatWindow.completedSteps", messageCount));
  if (toolCallCount > 0) parts.push(tn("chatWindow.toolCallCount", toolCallCount));
  // First slice of #392: the turn's duration and token totals ride on the
  // same summary line. Either part is omitted when its data is unavailable,
  // so a missing timestamp or missing usage never renders as zero.
  const duration = formatTurnDuration(turnStats?.durationMs ?? null);
  if (duration) parts.push(duration);
  if (turnStats && turnStats.inputTokens !== null) {
    parts.push(t("chatWindow.turnTokens", {
      input: formatTokens(turnStats.inputTokens) ?? "0",
      output: formatTokens(turnStats.outputTokens ?? 0) ?? "0",
      cached: formatTokens(turnStats.cacheReadTokens ?? 0) ?? "0",
    }));
  }

  return (
    <div style={{ marginBottom: 4 }}>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="process-details-toggle"
        title={expanded ? t("chatWindow.collapseProcessDetails") : t("chatWindow.expandProcessDetails")}
      >
        <Layers
          size={12}
          strokeWidth={1.8}
          aria-hidden="true"
          style={{ flexShrink: 0, color: "var(--accent)" }}
        />
        <ChevronDown
          size={12}
          strokeWidth={1.8}
          aria-hidden="true"
          style={{
            flexShrink: 0,
            transform: expanded ? "rotate(180deg)" : "none",
            transition: "transform var(--dur-fast) var(--ease-out-warm)",
          }}
        />
        <span className="process-details-label" aria-live={liveStatus ? "polite" : undefined}>
          {parts.join(" · ")}
        </span>
      </button>
      {expanded && (compact ? (
        <CompactDetails liveStatus={liveStatus} messageCount={messageCount}>{children}</CompactDetails>
      ) : (
        <div style={{ marginTop: 3 }}>
          {children()}
        </div>
      ))}
    </div>
  );
}

/** Render a folded activity run exactly as it streamed: one entry per piece, never merged across messages. */
export function renderActivityPieces(messages: AgentMessage[], pieces: ActivityPiece[], renderMessage: RenderMessage): ReactNode[] {
  return pieces.map((piece, pieceIdx) => {
    if (!piece.blocks) return renderMessage(piece.index, { attachRef: false, keyPrefix: "activity" });
    const msg = messages[piece.index] as AssistantMessage;
    return renderMessage(piece.index, {
      attachRef: false,
      keyPrefix: `activity-${pieceIdx}`,
      messageOverride: { ...withAssistantBlocks(msg, piece.blocks, { omitUsage: true }), errorMessage: undefined },
      showTimestamp: false,
      sourceBlockIndices: piece.blocks.map((block) => msg.content.indexOf(block)),
    });
  });
}

/** Render one user turn as keyed transcript entries for `CommittedTranscript`'s row list. */
export function renderTranscriptGroupRow(row: TranscriptGroupRow, { messages, renderMessage, flat, compact, liveStatus, messageRefs, visibleRefIndexByMessage }: TranscriptGroupRowContext): ReactNode[] {
  const { userIndex: userIdx, endIndex: endIdx, segments } = row;
  const rendered: ReactNode[] = [];

  if (flat) {
    // Live tail: stays flat so streaming updates and tool progress stay in
    // view, and folds once the run ends.
    for (let renderIdx = userIdx; renderIdx < endIdx; renderIdx++) {
      rendered.push(renderMessage(renderIdx));
    }
    return rendered;
  }

  rendered.push(renderMessage(userIdx));
  // Per-turn duration/token totals for the Process details summary (#392,
  // first slice): one aggregate for the whole turn, shown on each of its
  // folded rows.
  const turnStats = summarizeTurnStats(messages, userIdx, endIdx);
  // A message split across segments keeps its navigation ref on the first one.
  const attached = new Set<number>();
  const liveSegment = liveStatus ? segments.findLastIndex((segment) => segment.kind === "activity") : -1;
  segments.forEach((segment, segmentIdx) => {
    if (segment.kind === "text") {
      const msg = messages[segment.index] as AssistantMessage;
      const override = withAssistantBlocks(msg, segment.blocks, { omitUsage: !segment.last });
      if (!segment.last) override.errorMessage = undefined;
      rendered.push(renderMessage(segment.index, {
        attachRef: !attached.has(segment.index),
        keyPrefix: `text-${segmentIdx}`,
        messageOverride: override,
        ...(segment.last ? {} : { showTimestamp: false }),
        // Thinking can ride in a text segment; deferred text loads by source index.
        sourceBlockIndices: segment.blocks.map((block) => msg.content.indexOf(block)),
      }));
      attached.add(segment.index);
      return;
    }
    const refIdx = segment.pieces
      .filter((piece) => !attached.has(piece.index))
      .map((piece) => visibleRefIndexByMessage.get(piece.index))
      .find((value): value is number => typeof value === "number");
    for (const piece of segment.pieces) attached.add(piece.index);
    rendered.push(
      <div
        key={`activity-${userIdx}-${segmentIdx}`}
        ref={refIdx === undefined ? undefined : (el) => { messageRefs.current[refIdx] = el; }}
      >
        <ProcessDetailsGroup
          messageCount={segment.stepCount}
          toolCallCount={segment.toolCallCount}
          turnStats={turnStats}
          compact={compact}
          liveStatus={segmentIdx === liveSegment ? liveStatus : null}
        >
          {() => renderActivityPieces(messages, segment.pieces, renderMessage)}
        </ProcessDetailsGroup>
      </div>,
    );
  });
  return rendered;
}
