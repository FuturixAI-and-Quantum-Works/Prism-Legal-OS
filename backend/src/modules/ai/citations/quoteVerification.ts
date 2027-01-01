import type { CitationVerification, DocumentCitationPage } from "@prism/protocol";

type Page = Readonly<{ number: number | null; text: string }>;
type PageSpan = Readonly<{ first: number | null; last: number | null }>;
type Token = Readonly<{ word: string; page: number | null }>;

export type QuoteCheck = Readonly<{
  verification: CitationVerification;
  page: DocumentCitationPage;
}>;

export type QuoteVerifier = (quote: string, page: DocumentCitationPage) => QuoteCheck;

const PAGE_BREAK = "[[PAGE_BREAK]]";
const MIN_TOLERANT_WORDS = 5;
const WORDS_PER_ALLOWED_DIFFERENCE = 10;
const ARTICLES = new Set(["a", "an", "the"]);

const WORD_CHARACTER = /[\p{L}\p{N}]/u;
const DIGIT = /\p{N}/u;
const IGNORED_CHARACTER = /[\s\u00ad'"`‘’‚‛“”„‟«»]/u;
const DASH = /\p{Pd}/u;
const TOKEN = /[$€£₹]?[\p{L}\p{N}]+(?:[.,'’\p{Pd}][\p{L}\p{N}]+)*%?/gu;

function splitPages(text: string): Page[] {
  if (!text.startsWith("[Page 1]")) return [{ number: null, text }];
  const starts: { marker: number; text: number }[] = [];
  for (const marker of text.matchAll(/^\[Page (\d+)\]$/gm)) {
    if (Number(marker[1]) !== starts.length + 1) continue;
    starts.push({ marker: marker.index, text: marker.index + marker[0].length });
  }
  return starts.map((start, index) => ({
    number: index + 1,
    text: text.slice(start.text, starts[index + 1]?.marker),
  }));
}

function isInsideWord(text: string, index: number): boolean {
  const character = text[index] ?? "";
  if (WORD_CHARACTER.test(character)) return true;
  return (
    /[.,]/.test(character) && DIGIT.test(text[index - 1] ?? "") && DIGIT.test(text[index + 1] ?? "")
  );
}

function canonicalize(pages: readonly Page[]) {
  const characters: string[] = [];
  const pageAt: (number | null)[] = [];
  const continuesWord: boolean[] = [];
  for (const page of pages) {
    const source = page.text.normalize("NFKC").toLowerCase();
    for (let index = 0; index < source.length; index += 1) {
      const character = source[index];
      if (IGNORED_CHARACTER.test(character)) continue;
      const isDash = DASH.test(character);
      if (isDash && !DIGIT.test(source[index + 1] ?? "")) continue;
      characters.push(isDash ? "-" : character);
      pageAt.push(page.number);
      continuesWord.push(
        index > 0 && isInsideWord(source, index - 1) && isInsideWord(source, index),
      );
    }
  }
  return { text: characters.join(""), pageAt, continuesWord };
}

function findExact(document: ReturnType<typeof canonicalize>, quote: string): PageSpan[] {
  const needle = canonicalize([{ number: null, text: quote }]).text.replace(
    /^[^\p{L}\p{N}$€£₹]+|[^\p{L}\p{N}%]+$/gu,
    "",
  );
  if (!needle) return [];
  const spans: PageSpan[] = [];
  for (
    let start = document.text.indexOf(needle);
    start >= 0;
    start = document.text.indexOf(needle, start + 1)
  ) {
    const end = start + needle.length;
    if (document.continuesWord[start] || document.continuesWord[end]) continue;
    spans.push({
      first: document.pageAt[start] ?? null,
      last: document.pageAt[end - 1] ?? null,
    });
  }
  return spans;
}

function tokenize(pages: readonly Page[]): Token[] {
  return pages.flatMap((page) =>
    Array.from(
      page.text
        .normalize("NFKC")
        .toLowerCase()
        .replace(/(\p{L})[\u00ad\p{Pd}]\s+(?=\p{L})/gu, "$1")
        .matchAll(TOKEN),
      (match) => ({
        word: match[0]
          .replace(/['’]|\p{Pd}(?!\p{N})/gu, "")
          .replace(/(\p{N}),(?=\p{N}{3})/gu, "$1"),
        page: page.number,
      }),
    ),
  );
}

function isScanMisread(left: string, right: string): boolean {
  if (left.length !== right.length || left.length < 4) return false;
  const differences = Array.from(left).flatMap((character, index) =>
    character === right[index] ? [] : [index],
  );
  if (differences.length !== 1) return false;
  const [index] = differences;
  const shared = left.slice(0, index) + left.slice(index + 1);
  return (
    /^\p{L}+$/u.test(shared) && DIGIT.test(left[index] ?? "") !== DIGIT.test(right[index] ?? "")
  );
}

function alignTolerantly(
  document: readonly Token[],
  start: number,
  quote: readonly Token[],
): number | null {
  let remaining = Math.ceil(quote.length / WORDS_PER_ALLOWED_DIFFERENCE);
  let position = start;
  let index = 0;
  while (index < quote.length) {
    const actual = document[position]?.word;
    const expected = quote[index].word;
    if (actual === expected) {
      position += 1;
      index += 1;
      continue;
    }
    remaining -= 1;
    if (remaining < 0) return null;
    const actualIsArticle = actual !== undefined && ARTICLES.has(actual);
    if (
      actual !== undefined &&
      ((actualIsArticle && ARTICLES.has(expected)) || isScanMisread(actual, expected))
    ) {
      position += 1;
      index += 1;
    } else if (actualIsArticle) {
      position += 1;
    } else if (ARTICLES.has(expected)) {
      index += 1;
    } else {
      return null;
    }
  }
  return position;
}

function findTolerantly(document: readonly Token[], quote: string): PageSpan[] {
  const words = tokenize([{ number: null, text: quote }]);
  if (words.length < MIN_TOLERANT_WORDS) return [];
  return document.flatMap((token, start) => {
    const end = alignTolerantly(document, start, words);
    return end === null ? [] : [{ first: token.page, last: document[end - 1]?.page ?? null }];
  });
}

function pageRange(page: DocumentCitationPage): readonly [number, number] {
  if (typeof page === "number") return [page, page];
  const [first, last] = page.split("-").map(Number);
  return [first, last];
}

function toCitationPage(first: number, last: number): DocumentCitationPage {
  return first === last ? first : `${first}-${last}`;
}

export function createQuoteVerifier(documentText: string): QuoteVerifier {
  const pages = splitPages(documentText);
  const canonical = canonicalize(pages);
  let tokens: Token[] | undefined;

  const find = (quote: string): PageSpan[] => {
    const exact = findExact(canonical, quote);
    if (exact.length) return exact;
    tokens ??= tokenize(pages);
    return findTolerantly(tokens, quote);
  };

  const findAcrossPageBreak = (parts: readonly string[]): PageSpan[] => {
    if (parts.length !== 2) return [];
    const [before, after] = parts.map(find);
    return before.flatMap((head) =>
      after
        .filter((tail) => head.last !== null && tail.first === head.last + 1)
        .map((tail) => ({ first: head.first, last: tail.last })),
    );
  };

  return (quote, page) => {
    const parts = quote.split(PAGE_BREAK);
    const contiguous = find(parts.join(" "));
    const spans = contiguous.length ? contiguous : findAcrossPageBreak(parts);
    if (spans.length === 0) return { verification: "unverified", page };

    const [citedFirst, citedLast] = pageRange(page);
    const paged = spans.flatMap(({ first, last }) =>
      first === null || last === null ? [] : [{ first, last }],
    );
    const isCitedPage = paged.some(({ first, last }) => first === citedFirst && last === citedLast);
    if (paged.length === 0 || isCitedPage) return { verification: "verified", page };

    const nearest = paged.reduce((best, span) =>
      Math.abs(span.first - citedFirst) < Math.abs(best.first - citedFirst) ? span : best,
    );
    return {
      verification: "page_corrected",
      page: toCitationPage(nearest.first, nearest.last),
    };
  };
}
