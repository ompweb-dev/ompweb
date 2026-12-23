import assert from "node:assert/strict";
import "../tests/setup-dom.mjs";
import test, { afterEach } from "node:test";
import React from "react";
const { cleanup, render } = await import("@testing-library/react/pure.js");

const { ChatLiveTail, liveReplyOnly } = await import("./ChatWindow-live-tail.tsx");
afterEach(cleanup);

const reply = {
  role: "assistant",
  provider: "p",
  model: "m",
  timestamp: 1_700_000_000_000,
  content: [{ type: "text", text: "Hello from the live reply" }],
};

test("compact streaming keeps the reply and errors without mutating activity history", () => {
  const call = { type: "toolCall", toolCallId: "a", toolName: "read", input: {} };
  const working = { ...reply, content: [{ type: "thinking", thinking: "plan" }, call] };
  assert.equal(liveReplyOnly(working), null);
  assert.deepEqual(liveReplyOnly({ ...reply, content: [...working.content, ...reply.content] }), reply);
  assert.equal(working.content.length, 2);
  const error = { ...working, errorMessage: "Stopped" };
  assert.equal(liveReplyOnly(error), error);
  assert.equal(liveReplyOnly(null), null);
});

test("one compact summary stays open through the first step and completion", async () => {
  const { ProcessDetailsGroup } = await import("./ChatWindow-transcript-group-row.tsx");
  const user = (await import("@testing-library/user-event")).default.setup();
  const view = (liveStatus, count) => React.createElement(ProcessDetailsGroup, {
    compact: true, liveStatus, messageCount: count, toolCallCount: count,
  }, () => count ? "Saved tool card" : null);
  const { container, getByRole, rerender } = render(view("Waiting", 0));
  const toggle = getByRole("button");
  assert.equal(toggle.textContent, "Waiting");
  assert.equal(container.querySelector(".process-details-scroll"), null);
  await user.click(toggle);
  const panel = container.querySelector(".process-details-scroll");
  rerender(view("Running", 1));
  assert.match(toggle.textContent, /^Running · /);
  assert.match(panel.textContent, /Saved tool card/);
  rerender(view(null, 1));
  assert.equal(container.querySelector(".process-details-scroll"), panel);
  assert.doesNotMatch(container.textContent, /Running/);
  await user.click(toggle);
  assert.equal(container.querySelector(".process-details-scroll"), null);
});

function renderTail(isStreaming) {
  return render(React.createElement(ChatLiveTail, {
    streamingMessage: reply,
    isStreaming,
    liveTokensPerSecond: isStreaming ? 42 : undefined,
    pendingToolHeaders: [],
    deferredBash: [],
    pendingBash: null,
    toolResults: new Map(),
    modelNames: {},
    cwd: undefined,
    sessionId: "s",
    toolCallsDefaultCollapsed: true,
    expandThinkingByDefault: false,
    hideThinking: false,
  }));
}

test("a reply omp is still generating renders as live: speed shown, finished-reply actions hidden", () => {
  const { container } = renderTail(true);
  assert.ok(container.querySelector('[data-live="true"]'), "the live reply is marked live");
  assert.match(container.textContent, /42\.0 t\/s/);
  assert.equal(container.querySelector(".message-assistant-footer"), null);
});

test("a finished reply held until its saved row appears renders as finished", () => {
  const { container } = renderTail(false);
  assert.equal(container.querySelector('[data-live="true"]'), null);
  assert.doesNotMatch(container.textContent, /t\/s/);
  assert.ok(container.querySelector(".message-assistant-footer"), "copy actions are available once the reply finished");
});
