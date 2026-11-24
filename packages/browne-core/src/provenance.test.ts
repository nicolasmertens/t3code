import { describe, expect, it } from "vite-plus/test";
import { auditGroundingProvenance, extractBindingClaims } from "./provenance.ts";

describe("extractBindingClaims", () => {
  it("extracts percentages, currencies, statutory references, and Odoo ERP models", () => {
    const claims = extractBindingClaims(
      "Per Art. 45 WBTW and WIB 92, apply 21% VAT on €1,234.56 (69% restaurant rule) in account.move.line.",
    );
    const kinds = claims.map((c) => `${c.kind}:${c.match}`);
    expect(kinds).toContain("percentage_rate:21%");
    expect(kinds).toContain("percentage_rate:69%");
    expect(kinds).toContain("currency_amount:€1,234.56");
    expect(kinds).toContain("statutory_reference:Art. 45");
    expect(kinds).toContain("statutory_reference:WBTW");
    expect(kinds).toContain("statutory_reference:WIB 92");
    expect(kinds).toContain("erp_identifier:account.move.line");
  });
});

describe("auditGroundingProvenance", () => {
  it("fails closed when a flash model emits unverified binding rates without tool evidence", () => {
    const report = auditGroundingProvenance({
      assistantText: "Belgian restaurant costs are 100% deductible and registration duty is 3%.",
      toolEvidence: [],
      requireProvenance: true,
    });
    expect(report.status).toBe("uncited_claims");
    expect(report.uncitedClaims.map((c) => c.match)).toEqual(["100%", "3%"]);
    expect(report.verifiedClaims).toEqual([]);
  });

  it("marks claims verified when backed by groundable harness tool outputs", () => {
    const report = auditGroundingProvenance({
      assistantText: "Per Art. 53 WIB 92, restaurant expenses are 69% deductible for €2,383.20.",
      toolEvidence: [
        {
          toolName: "tax_lookup_be",
          outputExcerpt:
            "WIB 92 Art. 53: restaurant costs limited to 69% deduction. Net €2,383.20.",
        },
        {
          toolName: "erp_dry_run",
          outputExcerpt: "account.move validated.",
        },
      ],
      requireProvenance: true,
    });
    expect(report.status).toBe("verified");
    expect(report.uncitedClaims).toEqual([]);
    expect(report.verifiedClaims.length).toBeGreaterThanOrEqual(4);
    expect(report.groundableToolsUsed).toEqual(["tax_lookup_be", "erp_dry_run"]);
  });

  it("ignores non-groundable tools and passes cleanly for general non-claim responses", () => {
    const report = auditGroundingProvenance({
      assistantText: "Updated the React component spacing and verified unit tests pass.",
      toolEvidence: [{ toolName: "ui_helper", outputExcerpt: "69% 21%" }],
      requireProvenance: false,
    });
    expect(report.status).toBe("not_applicable");
    expect(report.groundableToolsUsed).toEqual([]);
  });
});
