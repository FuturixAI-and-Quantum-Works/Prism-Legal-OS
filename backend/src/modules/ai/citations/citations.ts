import {
  CITATIONS_OPEN_TAG,
  parseDocumentCitationBlock,
  type CitationBlockResult,
  type CitationVerification,
  type DocumentCitation,
} from "@prism/protocol";
import type { AssistantEvent, DocIndex } from "../tools/runtimeTypes.js";
import { createQuoteVerifier, type QuoteVerifier } from "./quoteVerification.js";

export { CITATIONS_OPEN_TAG };

export type DocumentCitationAnnotation =
  | (DocumentCitation & {
      type: "citation_data";
      resolution: "resolved";
      document_id: string;
      version_id: string | null;
      version_number: number | null;
      filename: string;
    })
  | (DocumentCitation & {
      type: "citation_data";
      resolution: "unresolved";
      reason: "unknown_document";
      document_id: null;
      version_id: null;
      version_number: null;
      filename: null;
    });

export type CheckedCitationAnnotation = DocumentCitationAnnotation & {
  verification: CitationVerification;
};

export type UnverifiedCitationPolicy = "flag" | "drop";

function resolveCitation(
  citation: DocumentCitation,
  docIndex: DocIndex,
): DocumentCitationAnnotation {
  const document = docIndex[citation.doc_id];
  if (!document) {
    return {
      ...citation,
      type: "citation_data",
      resolution: "unresolved",
      reason: "unknown_document",
      document_id: null,
      version_id: null,
      version_number: null,
      filename: null,
    };
  }

  return {
    ...citation,
    type: "citation_data",
    resolution: "resolved",
    document_id: document.document_id,
    version_id: document.version_id ?? null,
    version_number: document.version_number ?? null,
    filename: document.filename,
  };
}

export function parseDocumentCitationAnnotations(
  text: string,
  docIndex: DocIndex,
): CitationBlockResult<DocumentCitationAnnotation> {
  const result = parseDocumentCitationBlock(text);
  if (result.status !== "valid") return result;
  return {
    ...result,
    citations: result.citations.map((citation) => resolveCitation(citation, docIndex)),
  };
}

export async function verifyCitations(
  citations: readonly DocumentCitationAnnotation[],
  readDocument: (docId: string) => Promise<string | null>,
  policy: UnverifiedCitationPolicy,
): Promise<CheckedCitationAnnotation[]> {
  if (citations.length === 0) return [];
  const verifiers = new Map<string, QuoteVerifier | null>();
  const counts: Record<CitationVerification, number> = {
    verified: 0,
    page_corrected: 0,
    unverified: 0,
  };
  const checked: CheckedCitationAnnotation[] = [];
  for (const citation of citations) {
    if (citation.resolution === "resolved" && !verifiers.has(citation.doc_id)) {
      const text = await readDocument(citation.doc_id);
      verifiers.set(citation.doc_id, text === null ? null : createQuoteVerifier(text));
    }
    const verify = verifiers.get(citation.doc_id);
    const result = verify
      ? verify(citation.quote, citation.page)
      : { verification: "unverified" as const, page: citation.page };
    counts[result.verification] += 1;
    checked.push({ ...citation, ...result });
  }
  console.info("[citations] checked", counts);
  return policy === "drop"
    ? checked.filter((citation) => citation.verification !== "unverified")
    : checked;
}

export function extractAnnotations(
  citations: readonly unknown[],
  events?: readonly AssistantEvent[],
): unknown[] {
  const out: unknown[] = [...citations];
  if (events) {
    for (const event of events) {
      if (event.type === "doc_edited") {
        for (const annotation of event.annotations) {
          out.push({ ...annotation, type: "edit_data" });
        }
      }
    }
  }
  return out;
}
