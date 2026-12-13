import { call } from "./bridge";

export async function copyToClipboard(text: string): Promise<boolean> {
  const allowed =
    typeof navigator !== "undefined" &&
    !!navigator.clipboard &&
    (
      document as Document & {
        featurePolicy?: { allowsFeature: (s: string) => boolean };
      }
    ).featurePolicy?.allowsFeature("clipboard-write") !== false;
  if (allowed) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
  }
  try {
    const res = await call<{ ok?: boolean }>("clipboard_copy", { text });
    return res?.ok !== false;
  } catch {
    return false;
  }
}
