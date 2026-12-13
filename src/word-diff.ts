import { diffWordsWithSpace } from "diff";
import type { Line } from "./types";

export type DiffPart = {
  text: string;
  changed: boolean;
};

const MAX_WORD_DIFF_LINE_LENGTH = 1500;
const MAX_PAIR_LINES = 40;

export function computeWordDiff(
  oldText: string,
  newText: string,
): { oldParts: DiffPart[]; newParts: DiffPart[] } | null {
  if (
    oldText === newText ||
    oldText.length > MAX_WORD_DIFF_LINE_LENGTH ||
    newText.length > MAX_WORD_DIFF_LINE_LENGTH
  ) {
    return null;
  }
  const chunks = diffWordsWithSpace(oldText, newText);
  const oldParts: DiffPart[] = [];
  const newParts: DiffPart[] = [];
  let hasOldChange = false;
  let hasNewChange = false;
  let unchanged = 0;

  for (const chunk of chunks) {
    if (chunk.removed) {
      oldParts.push({ text: chunk.value, changed: true });
      hasOldChange = true;
    } else if (chunk.added) {
      newParts.push({ text: chunk.value, changed: true });
      hasNewChange = true;
    } else {
      unchanged += chunk.value.length;
      oldParts.push({ text: chunk.value, changed: false });
      newParts.push({ text: chunk.value, changed: false });
    }
  }

  // If lines share almost nothing, highlighting every token as changed adds noise.
  if (
    (!hasOldChange && !hasNewChange) ||
    (unchanged === 0 && Math.max(oldText.length, newText.length) > 12)
  ) {
    return null;
  }
  return { oldParts, newParts };
}

export function pairDiffWordHighlights(
  lines: Line[],
): Map<Line, DiffPart[]> {
  const highlights = new Map<Line, DiffPart[]>();
  for (let i = 0; i < lines.length; ) {
    const row = lines[i];
    if (row.kind !== "-" && row.kind !== "+") {
      i++;
      continue;
    }
    const dels: Line[] = [];
    const adds: Line[] = [];
    while (lines[i]?.kind === "-") dels.push(lines[i++]);
    while (lines[i]?.kind === "+") adds.push(lines[i++]);
    if (!dels.length || !adds.length) continue;
    if (dels.length > MAX_PAIR_LINES || adds.length > MAX_PAIR_LINES) continue;
    const count = Math.min(dels.length, adds.length);
    for (let j = 0; j < count; j++) {
      const del = dels[j];
      const add = adds[j];
      const result = computeWordDiff(del.text, add.text);
      if (!result) continue;
      highlights.set(del, result.oldParts);
      highlights.set(add, result.newParts);
    }
  }
  return highlights;
}
