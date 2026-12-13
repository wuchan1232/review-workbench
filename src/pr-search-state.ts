import { useEffect, useRef, useState } from "react";
import { call, key } from "./bridge";
import { canSearchPR, type SearchPage } from "./pr-search-query";
import { uniquePRs } from "./inbox";
import type { Summary } from "./types";

type Search = {
  scope: string;
  rows: Summary[];
  next?: number;
  incomplete: boolean;
  pending: boolean;
  error: string;
};
const initial = (scope: string): Search => ({
  scope,
  rows: [],
  incomplete: false,
  pending: false,
  error: "",
});

export function usePRSearch(ready: boolean, viewer: string, input: string) {
  const query = input.trim();
  const scope =
    ready && viewer && canSearchPR(query)
      ? JSON.stringify([viewer, query])
      : "";
  const [result, setResult] = useState<Search>(() => initial(""));
  const [job, setJob] = useState({ scope: "", page: 1, revision: 0 });
  const page = job.scope === scope ? job.page : 1;
  const latest = useRef("");
  latest.current = scope;
  useEffect(() => {
    if (!scope) return;
    let alive = true;
    setResult((previous) => ({
      ...(page > 1 && previous.scope === scope ? previous : initial(scope)),
      pending: true,
      error: "",
    }));
    const timer = setTimeout(
      async () => {
        try {
          const data = await call<SearchPage>(
            "pr_search",
            { key, viewer, query, page },
            () => alive && latest.current === scope,
          );
          if (!alive || latest.current !== scope) return;
          setResult((prev) => ({
            scope,
            rows:
              page === 1 ? data.rows : uniquePRs([...prev.rows, ...data.rows]),
            next: data.next,
            incomplete: data.incomplete || (page > 1 && prev.incomplete),
            pending: false,
            error: "",
          }));
        } catch (err) {
          if (!alive || latest.current !== scope) return;
          setResult((prev) => ({
            ...(prev.scope === scope ? prev : initial(scope)),
            pending: false,
            error: err instanceof Error ? err.message : "GitHub 搜索失败",
          }));
        }
      },
      page === 1 ? 300 : 0,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [scope, query, viewer, page, job.revision]);

  if (!scope) return undefined;
  const state =
    result.scope === scope ? result : { ...initial(scope), pending: true };
  return {
    ...state,
    browse: () => {
      if (state.pending || (!state.error && !state.next)) return;
      setJob((old) => ({
        scope,
        page: state.error ? page : state.next!,
        revision: old.revision + 1,
      }));
    },
  };
}
