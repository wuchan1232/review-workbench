const repoPattern = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i;
export function checkRepo(repo: string) {
  if (!repoPattern.test(repo) || /\/\.{1,2}$/.test(repo))
    throw Error("无效 GitHub 仓库");
  return repo;
}
export function parsePR(s: string) {
  const m =
    /^https:\/\/github\.com\/([^/?#]+\/[^/?#]+)\/pull\/([1-9]\d{0,9})(?:\/(?:files|commits|checks))?\/?(?:[?#][^\s]*)?$/i.exec(
      s.trim(),
    );
  if (!m)
    throw Error(
      "请打开具体的 Pull Request，复制包含 /pull/编号 的完整 GitHub 链接。",
    );
  const repo = checkRepo(m[1]),
    num = m[2];
  return {
    repo,
    num,
    url: "https://github.com/" + repo + "/pull/" + num,
    path: "repos/" + repo + "/pulls/" + num,
  };
}

// Windows Explorer's “Copy as path” includes double quotes.
export function address(value: string) {
  return value.trim().replace(/^"([^"]+)"$/, "$1");
}
export function sourceKind(input: string) {
  const value = address(input);
  if (/^(?:[a-z]:[\\/]|\/(?!\/))/i.test(value)) return "folder";
  if (/^(?:https?:\/\/|github\.com\/)/i.test(value)) return "url";
  return "";
}
