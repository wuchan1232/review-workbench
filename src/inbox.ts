import { address, parsePR } from "./source";
import { sections, type Section, type Summary } from "./types";

export const samePR = (a: string, b?: string) =>
  a.toLowerCase() === b?.toLowerCase();

export function uniquePRs(items: Summary[]) {
  const seen = new Set<string>();
  return items.filter(({ url }) => {
    const key = url.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// A shorthand can only target a concrete GitHub PR, never an arbitrary host.
export function reference(input: string) {
  const s = address(input);
  const short = /^([^\s/#]+\/[^\s/#]+)#([1-9]\d{0,9})$/.exec(s);
  const url = short
    ? "https://github.com/" + short[1] + "/pull/" + short[2]
    : s.replace(/^github\.com\//i, "https://github.com/");
  try {
    return parsePR(url).url;
  } catch {
    return undefined;
  }
}

export function searchInbox(query: string, items: Summary[]) {
  const q = query.trim().toLowerCase();
  const url = reference(q);
  const number = /^#?([1-9]\d{0,9})$/.exec(q)?.[1];
  const words = q.split(/\s+/);
  return uniquePRs(items).filter((p) => {
    if (url) return samePR(p.url, url);
    if (number) return p.url.endsWith("/pull/" + number);
    const haystack = [p.title, p.url, p.author].join(" ").toLowerCase();
    return words.every((w) => haystack.includes(w));
  });
}

export function sectionOrder(saved: readonly Section[] = []) {
  const keys = Object.keys(sections) as Section[];
  return [...new Set([...saved.filter(k => keys.includes(k)), ...keys])];
}
export function moveSection(order: Section[], from: Section, to: Section, after: boolean) {
  if (from === to || !order.includes(from) || !order.includes(to)) return order;
  const next = order.filter(k => k !== from);
  next.splice(next.indexOf(to) + (after ? 1 : 0), 0, from);
  return next;
}

// Only keep the sidebar fields, never PR bodies, diffs or local paths.
export function visit(history: Summary[], item: Summary, owner: string) {
  const { url, title, author, time } = item;
  const mine = history.filter((x) => (x.owner || "") === owner);
  const others = history.filter((x) => (x.owner || "") !== owner);
  return [
    ...uniquePRs([{ url, title, author, time, owner }, ...mine]).slice(0, 20),
    ...others,
  ];
}

export const forViewer = (items: Summary[], viewer: string) =>
  uniquePRs(items.filter((x) => (x.owner || "") === viewer));
