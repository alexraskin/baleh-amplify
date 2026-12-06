/*
 * Message search matches in code (text is sealed at rest, so no SQL on it). Both the
 * query and the text go through this, so spelling variants that readers treat as the
 * same letter match: Arabic vs Persian yeh/kaf, harakat, accents, ZWNJ, Turkish İ/ı.
 */
export function normalizeForSearch(text: string, language?: string) {
  return text
    .normalize("NFKC")
    .toLocaleLowerCase(language)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/\u200c|\u200d|\u0640/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
