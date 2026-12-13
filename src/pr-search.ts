import { uniquePRs } from "./inbox";
import { summary } from "./github";
import { prSearchEndpoint, type SearchPage } from "./pr-search-query";

export async function searchGitHubPRs(
  input: string,
  page: number,
  api: (endpoint: string, authenticated: boolean) => Promise<unknown>,
): Promise<SearchPage> {
  const data = (await api(prSearchEndpoint(input, page), true)) as {
    items?: unknown[];
    total_count?: number;
    incomplete_results?: boolean;
  };
  if (!Array.isArray(data?.items))
    throw Error("Invalid GitHub search response");
  const rows = data.items.slice(0, 20).flatMap((value) => {
    const row = value as { pull_request?: unknown; title?: unknown };
    if (!row?.pull_request || typeof row.title !== "string") return [];
    try {
      return [summary(row)];
    } catch {
      return [];
    }
  });
  return {
    rows: uniquePRs(rows),
    next:
      page < 50 &&
      data.items.length >= 20 &&
      (typeof data.total_count !== "number" || data.total_count > page * 20)
        ? page + 1
        : undefined,
    incomplete: data.incomplete_results === true,
  };
}
