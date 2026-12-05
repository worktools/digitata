import assert from "node:assert/strict";
import test from "node:test";
import type { ChecksSummary, PRSummary } from "../shared/types.ts";
import { detailPollDelayMs, hasVolatileStatus, listPollDelayMs, pickLookaheadTargets } from "./prefetch.ts";

const okChecks: ChecksSummary = { total: 2, success: 2, failure: 0, pending: 0, state: "success" };
const pendingChecks: ChecksSummary = { total: 2, success: 1, failure: 0, pending: 1, state: "pending" };
const failChecks: ChecksSummary = { total: 2, success: 1, failure: 1, pending: 0, state: "failure" };

function makePR(over: Partial<PRSummary> = {}): PRSummary {
  return {
    repo: "calcit-lang/calcit",
    number: 1,
    title: "test",
    author: "tiye",
    headRefName: "feat",
    baseRefName: "main",
    isDraft: false,
    state: "OPEN",
    updatedAt: "2026-12-05T00:00:00Z",
    reviewDecision: "",
    additions: 1,
    deletions: 1,
    changedFiles: 1,
    labels: [],
    checks: okChecks,
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
    unresolvedThreads: 0,
    url: "https://github.com/calcit-lang/calcit/pull/1",
    ...over,
  };
}

test("pickLookaheadTargets picks next 3 items after selection or first 3 when unselected", () => {
  const items = [1, 2, 3, 4, 5, 6].map((n) => ({ repo: "o/r", number: n }));
  assert.deepEqual(
    pickLookaheadTargets(items, undefined).map((x) => x.number),
    [1, 2, 3],
  );
  assert.deepEqual(
    pickLookaheadTargets(items, "o/r#2").map((x) => x.number),
    [3, 4, 5],
  );
  assert.deepEqual(
    pickLookaheadTargets(items, "o/r#5").map((x) => x.number),
    [6],
  );
  assert.deepEqual(pickLookaheadTargets(items, "o/r#6"), []);
  assert.deepEqual(pickLookaheadTargets([], "o/r#1"), []);
});

test("detailPollDelayMs adapts to PR state and volatility", () => {
  assert.equal(detailPollDelayMs(undefined), null);
  assert.equal(detailPollDelayMs(makePR({ state: "MERGED" })), null);
  assert.equal(detailPollDelayMs(makePR({ mergeable: "UNKNOWN" })), 6_000);
  assert.equal(detailPollDelayMs(makePR({ checks: pendingChecks })), 15_000);
  assert.equal(detailPollDelayMs(makePR({ mergeable: "CONFLICTING" })), 30_000);
  assert.equal(detailPollDelayMs(makePR({ mergeStateStatus: "DIRTY" })), 30_000);
  assert.equal(detailPollDelayMs(makePR({ checks: failChecks })), 30_000);
  assert.equal(detailPollDelayMs(makePR({ unresolvedThreads: 2 })), 30_000);
  assert.equal(detailPollDelayMs(makePR()), 60_000);
});

test("listPollDelayMs and hasVolatileStatus detect active/blocking open PRs", () => {
  assert.equal(listPollDelayMs(undefined), null);
  assert.equal(listPollDelayMs([makePR({ state: "CLOSED", mergeable: "UNKNOWN" })]), 60_000);
  assert.equal(listPollDelayMs([makePR(), makePR({ number: 2, mergeable: "UNKNOWN" })]), 8_000);
  assert.equal(listPollDelayMs([makePR(), makePR({ number: 2, checks: pendingChecks })]), 25_000);
  assert.equal(listPollDelayMs([makePR(), makePR({ number: 2, mergeable: "CONFLICTING" })]), 25_000);
  assert.equal(listPollDelayMs([makePR(), makePR({ number: 2, unresolvedThreads: 1 })]), 25_000);
  assert.equal(listPollDelayMs([makePR()]), 60_000);

  assert.equal(hasVolatileStatus(makePR()), false);
  assert.equal(hasVolatileStatus(makePR({ state: "MERGED", checks: pendingChecks })), false);
  assert.equal(hasVolatileStatus(makePR({ checks: pendingChecks })), true);
  assert.equal(hasVolatileStatus(makePR({ mergeable: "CONFLICTING" })), true);
  assert.equal(hasVolatileStatus(makePR({ mergeable: "UNKNOWN" })), true);
  assert.equal(hasVolatileStatus(makePR({ unresolvedThreads: 1 })), true);
});
