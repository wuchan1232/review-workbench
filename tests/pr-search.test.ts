import test from "node:test";
import assert from "node:assert/strict";
import { canSearchPR, prSearchEndpoint } from "../src/pr-search-query";
import { searchGitHubPRs } from "../src/pr-search";

test("inbox search keeps direct links and local paths out of the remote API", () => {
  for (const query of [
    "owner/repo#3",
    "github.com/owner/repo/pull/41",
    "https://example.com/a",
    "D:\\my repo",
    "/home/my-repo",
    "#19",
    "",
    "x",
    "a\nb",
  ])
    assert.equal(canSearchPR(query), false, query);
  const u = new URL(
    prSearchEndpoint("repo:demo/studio & page=4 检查", 2),
    "https://api.github.com",
  );
  assert.equal(u.pathname, "/search/issues");
  assert.equal(u.searchParams.get("page"), "2");
  assert.equal(u.searchParams.get("q"), "is:pr repo:demo/studio & page=4 检查");
  assert.throws(
    () => prSearchEndpoint("sort:updated", 51),
    /Invalid search page/,
  );
});

test("remote results are authenticated, PR-only, bounded, canonical and paginated", async () => {
  const row = (n: number) => ({
    html_url: "https://github.com/example/studio/pull/" + n,
    pull_request: {},
    title: "title " + n,
    updated_at: "2026-12-11T00:00:00Z",
    user: { login: "demo" },
    body: "Never forward the PR body with a search hit.",
  });
  const items = Array.from({ length: 20 }, (_, i) => row(i + 1));
  items[1] = row(1);
  items[2] = { ...row(3), html_url: "https://example.com/pull/3" };
  items[3] = { ...row(4), pull_request: null! };
  const page = await searchGitHubPRs("phrase", 1, async (endpoint, auth) => {
    assert.equal(auth, true);
    assert.match(endpoint, /^search\/issues\?/);
    return { total_count: 22, items, incomplete_results: true };
  });
  assert.equal(page.next, 2);
  assert.equal(page.incomplete, true);
  assert.equal(page.rows.length, 17);
  assert.equal(page.rows[0].preview, undefined);
  await assert.rejects(
    searchGitHubPRs("phrase", 1, async () => ({})),
    /Invalid GitHub search response/,
  );
});
