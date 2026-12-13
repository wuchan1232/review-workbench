import { reference } from "./inbox";
import { address, sourceKind } from "./source";
import type { Summary } from "./types";

export type SearchPage = {
  rows: Summary[];
  next?: number;
  incomplete: boolean;
};

export function canSearchPR(input: string) {
  const q = address(input);
  return (
    q.length >= 2 &&
    q.length <= 256 &&
    !/[\r\n\x00-\x1f]/.test(q) &&
    !sourceKind(q) &&
    !reference(q) &&
    !/^#?\d+$/.test(q)
  );
}

export function prSearchEndpoint(input: string, page: number) {
  if (!canSearchPR(input)) throw Error("Invalid pull request search");
  if (!Number.isInteger(page) || page < 1 || page > 50)
    throw Error("Invalid search page");
  // No user-controlled endpoint or host. Keep PR-only outside the user's search text.
  const query = new URLSearchParams({
    q: "is:pr " + address(input),
    per_page: "20",
    page: String(page),
  });
  return "search/issues?" + query;
}
