// Direct GitHub REST/GraphQL client over Node's persistent HTTP keep-alive pool,
// seeded by `gh auth token`, with automatic fallback to the `gh` CLI if direct
// fetch hits a proxy/network error.

import { tmpdir } from "node:os";
import { run, runOk } from "./run.ts";

const GH_CWD = tmpdir();
const UA = "digitata";

let tokenPromise: Promise<string> | undefined;

export function invalidateToken() {
  tokenPromise = undefined;
}

async function getToken(): Promise<string> {
  tokenPromise ??= runOk("gh", ["auth", "token"], { cwd: GH_CWD })
    .then((s) => {
      const t = s.trim();
      if (!t) throw new Error("empty gh auth token");
      return t;
    })
    .catch((e) => {
      tokenPromise = undefined;
      throw e;
    });
  return tokenPromise;
}

type GraphqlBody<T> = { data?: T; errors?: { message?: string }[] };

function assertNoGraphqlErrors<T>(raw: GraphqlBody<T>): T {
  if (raw.errors?.length) {
    throw new Error(raw.errors.map((e) => e?.message ?? String(e)).join("; "));
  }
  return raw.data as T;
}

async function ghGraphqlFallback<T>(query: string, variables: Record<string, unknown>, timeoutMs: number): Promise<T> {
  const args = ["api", "graphql", "-f", `query=${query}`];
  for (const [k, v] of Object.entries(variables)) {
    if (v === undefined || v === null) continue;
    if (typeof v === "number" || typeof v === "boolean") args.push("-F", `${k}=${v}`);
    else args.push("-f", `${k}=${String(v)}`);
  }
  const raw = JSON.parse(await runOk("gh", args, { cwd: GH_CWD, timeoutMs })) as GraphqlBody<T>;
  return assertNoGraphqlErrors(raw);
}

/** Execute a GitHub GraphQL query/mutation with keep-alive HTTP and gh CLI fallback. */
export async function githubGraphql<T = any>(
  query: string,
  variables: Record<string, unknown> = {},
  timeoutMs = 60_000,
): Promise<T> {
  let retriedAuth = false;
  let retried5xx = false;

  while (true) {
    const token = await getToken();
    let res: Response;
    try {
      res = await fetch("https://api.github.com/graphql", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "user-agent": UA,
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      return ghGraphqlFallback<T>(query, variables, timeoutMs);
    }

    if (res.status === 401 && !retriedAuth) {
      retriedAuth = true;
      invalidateToken();
      continue;
    }
    if (res.status >= 500 && !retried5xx) {
      retried5xx = true;
      continue;
    }
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`github graphql failed (${res.status}): ${text.slice(0, 400)}`);
    }
    return assertNoGraphqlErrors(JSON.parse(text) as GraphqlBody<T>);
  }
}

/** Fetch a GitHub REST path as text, returning `{ status, text }`. */
export async function githubRestText(
  path: string,
  accept: string,
  timeoutMs = 120_000,
): Promise<{ status: number; text: string }> {
  const cleanPath = path.replace(/^\/+/, "");
  let retriedAuth = false;
  let retried5xx = false;

  while (true) {
    const token = await getToken();
    let res: Response;
    try {
      res = await fetch(`https://api.github.com/${cleanPath}`, {
        headers: {
          authorization: `Bearer ${token}`,
          accept,
          "user-agent": UA,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      const r = await run("gh", ["api", "-H", `Accept: ${accept}`, cleanPath], { cwd: GH_CWD, timeoutMs });
      if (r.code === 0) return { status: 200, text: r.stdout };
      if (/404|Not Found/i.test(r.stderr + r.stdout)) return { status: 404, text: r.stderr || r.stdout };
      throw new Error(`gh api ${cleanPath} failed (${r.code}): ${r.stderr.trim() || r.stdout.trim()}`);
    }

    if (res.status === 401 && !retriedAuth) {
      retriedAuth = true;
      invalidateToken();
      continue;
    }
    if (res.status >= 500 && !retried5xx) {
      retried5xx = true;
      continue;
    }
    return { status: res.status, text: await res.text() };
  }
}
