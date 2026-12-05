import type { PRDetail, PRSummary } from "../shared/types.ts";
import { isProgramPath, q as Q } from "./api.ts";
import { cachedAt, isInflight, load, peek, syncPRSummary } from "./store.ts";

export const PREFETCH_AHEAD = 3;

export interface LookaheadTarget {
  repo: string;
  number: number;
  headRefOid?: string;
}

/** Pick up to `ahead` PRs following `selectedKey` (or the first `ahead` PRs when none is selected). */
export function pickLookaheadTargets<T extends LookaheadTarget>(
  items: T[],
  selectedKey: string | undefined,
  ahead = PREFETCH_AHEAD,
): T[] {
  if (!items.length || ahead <= 0) return [];
  const idx = selectedKey ? items.findIndex((p) => `${p.repo}#${p.number}` === selectedKey) : -1;
  return idx < 0 ? items.slice(0, ahead) : items.slice(idx + 1, idx + 1 + ahead);
}

/** True when an open PR has in-flight or blocking status that can change soon. */
export function hasVolatileStatus(
  pr: Pick<PRSummary, "state" | "mergeable" | "mergeStateStatus" | "checks" | "unresolvedThreads">,
): boolean {
  if (pr.state !== "OPEN") return false;
  return (
    pr.mergeable === "UNKNOWN" ||
    pr.mergeable === "CONFLICTING" ||
    pr.mergeStateStatus === "DIRTY" ||
    pr.checks.state === "pending" ||
    (pr.unresolvedThreads ?? 0) > 0
  );
}

/** Adaptive poll interval (ms) for an open PR detail view, or null when polling is unnecessary. */
export function detailPollDelayMs(
  pr:
    | (Pick<PRSummary, "state" | "mergeable" | "mergeStateStatus" | "checks" | "unresolvedThreads"> & {
        reviewThreads?: PRDetail["reviewThreads"];
      })
    | undefined,
): number | null {
  if (!pr || pr.state !== "OPEN") return null;
  if (pr.mergeable === "UNKNOWN") return 6_000;
  if (pr.checks.state === "pending") return 15_000;
  const unresolved = pr.unresolvedThreads ?? (pr.reviewThreads ?? []).filter((t) => !t.isResolved).length;
  if (pr.mergeable === "CONFLICTING" || pr.mergeStateStatus === "DIRTY" || pr.checks.state === "failure" || unresolved > 0) {
    return 30_000;
  }
  return 60_000;
}

/** Adaptive poll interval (ms) for a sidebar PR list based on open items' volatility. */
export function listPollDelayMs(prs: PRSummary[] | undefined): number | null {
  if (!prs) return null;
  const open = prs.filter((p) => p.state === "OPEN");
  if (open.some((p) => p.mergeable === "UNKNOWN")) return 8_000;
  if (
    open.some(
      (p) =>
        p.checks.state === "pending" ||
        p.mergeable === "CONFLICTING" ||
        p.mergeStateStatus === "DIRTY" ||
        (p.unresolvedThreads ?? 0) > 0,
    )
  ) {
    return 25_000;
  }
  return 60_000;
}

const SETTLE_MS = 400;
const FRESH_MS = 30_000;
const diffHeadMap = new Map<string, string>();
let lookaheadGen = 0;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const isHidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";

/**
 * Sequentially warm up to `PREFETCH_AHEAD` upcoming PRs (detail → diff → program diffs),
 * waiting briefly so the currently selected PR finishes first. Returns a cancel callback.
 */
export function scheduleLookahead(targets: LookaheadTarget[], active?: { repo: string; number: number }): () => void {
  const myGen = ++lookaheadGen;
  if (!targets.length || typeof document === "undefined") {
    return () => {
      if (lookaheadGen === myGen) lookaheadGen++;
    };
  }

  void (async () => {
    await sleep(SETTLE_MS);
    if (myGen !== lookaheadGen) return;

    // Wait while the active PR's primary fetches are still in-flight or the tab is hidden.
    while (
      myGen === lookaheadGen &&
      (isHidden() ||
        (active && (isInflight(Q.pr(active.repo, active.number).key) || isInflight(Q.diff(active.repo, active.number).key))))
    ) {
      await sleep(150);
    }
    if (myGen !== lookaheadGen) return;

    for (const t of targets.slice(0, PREFETCH_AHEAD)) {
      if (myGen !== lookaheadGen || isHidden()) return;
      try {
        const qp = Q.pr(t.repo, t.number);
        const prAt = cachedAt(qp.key, qp.opts.persist);
        let pr = peek<PRDetail>(qp.key, qp.opts.persist);
        if (!pr || !prAt || Date.now() - prAt >= FRESH_MS || (t.headRefOid && pr.headRefOid !== t.headRefOid)) {
          pr = await load(qp.key, qp.fetch, { ...qp.opts, label: `预加载 #${t.number}` });
          syncPRSummary(t.repo, pr);
        }
        if (myGen !== lookaheadGen || !pr) return;

        const qd = Q.diff(t.repo, t.number, pr.headRefOid);
        const dKey = `${t.repo}#${t.number}`;
        const dAt = cachedAt(qd.key, false);
        if (!dAt || Date.now() - dAt >= FRESH_MS || diffHeadMap.get(dKey) !== pr.headRefOid) {
          await load(qd.key, qd.fetch, { ...qd.opts, label: `预加载 #${t.number} diff` });
          diffHeadMap.set(dKey, pr.headRefOid);
        }
        if (myGen !== lookaheadGen) return;

        for (const f of pr.files) {
          if (!isProgramPath(f.path)) continue;
          if (myGen !== lookaheadGen || isHidden()) return;
          const qpd = Q.programDiff(t.repo, t.number, f.path, pr.baseRefOid, pr.headRefOid);
          if (peek(qpd.key, qpd.opts.persist) !== undefined) continue;
          await load(qpd.key, qpd.fetch, { ...qpd.opts, label: `预加载 #${t.number} ${f.path}` });
        }
      } catch {
        // Lookahead is best-effort; skip failed items silently.
      }
    }
  })();

  return () => {
    if (lookaheadGen === myGen) lookaheadGen++;
  };
}
