import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamDataEvent } from "@prism/protocol";
import type { StreamChatParams } from "../../src/lib/llm/types.js";

const mocks = vi.hoisted(() => ({
  streamChatWithTools: vi.fn(),
  readDocumentContent: vi.fn(),
}));

vi.mock("../../src/lib/llm/index.js", () => ({
  resolveDefaultMainModel: () => "test-model",
  resolveModel: () => "test-model",
  streamChatWithTools: mocks.streamChatWithTools,
}));

vi.mock("../../src/modules/ai/tools/registry.js", () => ({
  getAiToolSchemas: () => [],
  toolRegistry: { execute: vi.fn() },
}));

vi.mock("../../src/modules/ai/tools/documentContent.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readDocumentContent: mocks.readDocumentContent,
}));

import { DocumentReadError } from "../../src/modules/ai/tools/documentContent.js";
import { runLLMStream } from "../../src/modules/ai/tools/runtimeCoordinator.js";

const citations = [
  { ref: 1, doc_id: "doc-0", page: 2, quote: "shall pay within 30 days" },
  { ref: 2, doc_id: "doc-0", page: 1, quote: "may terminate on 60 days notice" },
  { ref: 3, doc_id: "doc-0", page: 1, quote: "a quote the model made up" },
  { ref: 4, doc_id: "doc-404", page: 1, quote: "shall pay within 30 days" },
];

async function answer(unverifiedCitations?: "flag" | "drop") {
  mocks.streamChatWithTools.mockImplementationOnce(async (params: StreamChatParams) => {
    params.callbacks?.onContentDelta?.(
      `Answer [1].<CITATIONS>${JSON.stringify(citations)}</CITATIONS>`,
    );
  });
  const writes: StreamDataEvent[] = [];
  const result = await runLLMStream({
    apiMessages: [{ role: "user", content: "Review this" }],
    docStore: new Map([
      ["doc-0", { storage_path: "a.pdf", file_type: "pdf", filename: "Agreement.pdf" }],
    ]),
    docIndex: { "doc-0": { document_id: "document-0", filename: "Agreement.pdf" } },
    userId: "user-1",
    write: (event) => writes.push(event),
    signal: new AbortController().signal,
    unverifiedCitations,
    documentCreator: { createBlank: vi.fn(), createFromBuffer: vi.fn() },
  });
  const event = writes.find((candidate) => candidate.type === "citations");
  return { result, sent: event?.type === "citations" ? event.citations : undefined };
}

describe("citation verification in a chat turn", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    mocks.readDocumentContent.mockResolvedValue(
      "[Page 1]\nIntro.\n\n[Page 2]\nThe Buyer shall pay within 30 days.\n\n[Page 3]\nEither party may terminate on 60 days notice.",
    );
  });

  it("streams and returns the same checked citations, reading each document once", async () => {
    const { result, sent } = await answer();

    expect(sent).toMatchObject([
      { ref: 1, verification: "verified", page: 2, document_id: "document-0" },
      { ref: 2, verification: "page_corrected", page: 3 },
      { ref: 3, verification: "unverified", page: 1 },
      { ref: 4, verification: "unverified", resolution: "unresolved" },
    ]);
    expect(result.citations).toEqual(sent);
    expect(mocks.readDocumentContent).toHaveBeenCalledOnce();
    expect(console.info).toHaveBeenCalledWith("[citations] checked", {
      verified: 1,
      page_corrected: 1,
      unverified: 2,
    });
  });

  it("drops unverified citations when configured to", async () => {
    const { sent } = await answer("drop");

    expect(sent).toMatchObject([{ ref: 1 }, { ref: 2 }]);
    expect(sent).toHaveLength(2);
  });

  it("marks citations unverified when the document cannot be read", async () => {
    mocks.readDocumentContent.mockRejectedValue(
      new DocumentReadError("download_failed", "doc-0", "Agreement.pdf", "document-0", "Gone."),
    );

    const { sent } = await answer();

    expect(sent).toHaveLength(4);
    expect(sent).toMatchObject(citations.map(({ ref }) => ({ ref, verification: "unverified" })));
  });

  it("does not hide a cancelled turn", async () => {
    mocks.readDocumentContent.mockRejectedValue(new Error("aborted"));

    await expect(answer()).rejects.toThrow("aborted");
  });
});
