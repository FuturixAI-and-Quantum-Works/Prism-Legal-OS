import { describe, expect, it } from "vitest";
import { createQuoteVerifier } from "../../src/modules/ai/citations/quoteVerification.js";

const agreement = [
  "[Page 1]\nThe Employer shall pay the Employee a fee of $1,500.50 within 30 days of the invoice date. The Tenant is unable to terminate this lease early.",
  "[Page 2]\nEach party shall keep the Confiden- tial Information secret, and shall not disclose it to any third party without prior written con sent.  Notices must be sent by 5-10 March.",
  "[Page 3]\nThis c1ause survives the termination of this Agreement and binds the successors of",
  "[Page 4]\nPage 4 of 5 each party, whether or not they have signed it.",
  "[Page 5]\nThe Tenant is unable to terminate this lease early.",
].join("\n\n");

const check = createQuoteVerifier(agreement);

describe("quote verification", () => {
  it.each([
    ["an exact quote", "within 30 days of the invoice date", 1],
    ["different case and quote marks", "“THE EMPLOYER shall pay the employee”", 1],
    ["a line-break hyphen", "keep the Confidential Information secret", 2],
    ["a space inside a word from PDF extraction", "without prior written consent", 2],
    ["punctuation added at the end", "pay the Employee a fee of $1,500.50.", 1],
    ["a short exact quote", "written consent", 2],
    ["a dropped article", "pay Employee a fee of $1,500.50 within 30 days", 1],
    ["a digit the scanner misread", "This clause survives the termination of this Agreement", 3],
  ])("verifies %s", (_name, quote, page) => {
    expect(check(quote, page)).toEqual({ verification: "verified", page });
  });

  it.each([
    ["an invented quote", "The Landlord may enter the premises at any time"],
    ["a changed number", "shall pay the Employee a fee of $1,500.50 within 90 days"],
    ["a changed amount", "shall pay the Employee a fee of $1,500.00 within 30 days"],
    ["a changed currency", "shall pay the Employee a fee of €1,500.50 within 30 days"],
    ["swapped parties", "The Employee shall pay the Employee a fee of $1,500.50"],
    ["a dropped negation", "and shall disclose it to any third party without prior"],
    ["a softened duty", "The Employer may pay the Employee a fee of $1,500.50"],
    ["the opposite word", "The Tenant is able to terminate this lease early"],
    ["a quote that stops inside a word", "able to terminate this lease"],
    ["a number that stops early", "a fee of $1,500.5"],
    ["a joined number range", "Notices must be sent by 510 March"],
    ["punctuation only", "...”"],
  ])("does not verify %s", (_name, quote) => {
    expect(check(quote, 1)).toEqual({ verification: "unverified", page: 1 });
  });

  it("corrects a wrong page", () => {
    expect(check("shall not disclose it to any third party", 4)).toEqual({
      verification: "page_corrected",
      page: 2,
    });
  });

  it("accepts any page that holds a repeated quote, and otherwise picks the nearest", () => {
    const repeated = "unable to terminate this lease early";
    expect(check(repeated, 5)).toEqual({ verification: "verified", page: 5 });
    expect(check(repeated, 4)).toEqual({ verification: "page_corrected", page: 5 });
  });

  it("follows a quote over a page break with a footer in between", () => {
    const quote = "binds the successors of [[PAGE_BREAK]] each party, whether or not they have";
    expect(check(quote, "3-4")).toEqual({ verification: "verified", page: "3-4" });
    expect(check(quote, "1-2")).toEqual({ verification: "page_corrected", page: "3-4" });
  });

  it("does not join two parts that are not on neighbouring pages", () => {
    const quote = "pay the Employee a fee [[PAGE_BREAK]] whether or not they have signed it";
    expect(check(quote, "1-2").verification).toBe("unverified");
  });

  it("keeps the cited page when the document has no page markers", () => {
    const unpaged = createQuoteVerifier("The Supplier shall deliver the goods.\n[Page 9]\nEnd.");
    expect(unpaged("shall deliver the goods", 1)).toEqual({ verification: "verified", page: 1 });
  });

  it("ignores text inside a page that looks like a page marker", () => {
    const tricky = createQuoteVerifier(
      "[Page 1]\nFirst.\n[Page 7]\nStill the first page.\n\n[Page 2]\nSecond page text.",
    );
    expect(tricky("Still the first page", 7)).toEqual({ verification: "page_corrected", page: 1 });
    expect(tricky("Second page text", 2)).toEqual({ verification: "verified", page: 2 });
  });
});
