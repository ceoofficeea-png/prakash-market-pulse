import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client.server", () => {
  const calls: any[] = [];
  (globalThis as any).__importCalls = calls;
  let counter = 1;

  function resolveResult(table: string, mode: string) {
    if (mode === "delete") return { error: null };
    if (mode === "insert" || mode === "upsert" || mode === "update") {
      if (table === "workbook_imports") return { data: { id: 1 }, error: null };
      return { data: { id: counter++ }, error: null };
    }
    if (table === "countries") return { data: [{ code: "AE" }, { code: "IN" }], error: null };
    if (table === "campaigns") return { data: [], error: null };
    if (table === "social_accounts") return { data: [], error: null };
    if (table === "competitors") return { data: [], error: null };
    return { data: [], error: null };
  }

  function makeBuilder(table: string) {
    const state = { mode: "select" };
    const b: any = {};
    const record = (method: string, args: any[]) => {
      calls.push({ table, method, args });
    };
    for (const m of ["select", "insert", "upsert", "update", "delete"]) {
      b[m] = (...args: any[]) => {
        record(m, args);
        if (m !== "select") state.mode = m;
        return b;
      };
    }
    for (const m of ["in", "eq", "gte", "lte", "limit", "order", "maybeSingle", "single"]) {
      b[m] = (...args: any[]) => {
        record(m, args);
        return b;
      };
    }
    b.then = (resolve: any, reject: any) => {
      const result = resolveResult(table, state.mode);
      return Promise.resolve(result).then(resolve, reject);
    };
    b.catch = (fn: any) => Promise.resolve(resolveResult(table, state.mode)).catch(fn);
    return b;
  }

  const supabaseAdmin = { from: (table: string) => makeBuilder(table) };
  return { supabaseAdmin };
});

import { importMarketingWorkbook } from "@/lib/excel-import.server";

describe("competitor monthly dedup path", () => {
  beforeEach(() => {
    const calls = (globalThis as any).__importCalls as any[];
    calls.length = 0;
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("deletes prior monthly rows for the imported competitors before inserting", async () => {
    const sheets = [
      {
        name: "LinkedIn competitors",
        rows: [{ Name: "Rival Pump", Followers: 5000, Reactions: 120, Posts: 8 }],
      },
    ];

    const result = await importMarketingWorkbook(sheets, { fileName: "test.xlsx" });
    expect(result.counts.competitors).toBe(1);

    const calls = (globalThis as any).__importCalls as any[];
    const monthlyCalls = calls.filter((c) => c.table === "competitor_monthly");

    expect(monthlyCalls.some((c) => c.method === "delete")).toBe(true);

    const inCall = monthlyCalls.find((c) => c.method === "in");
    expect(inCall).toBeTruthy();
    expect(inCall.args[0]).toBe("competitor_id");

    const eqCall = monthlyCalls.find((c) => c.method === "eq");
    expect(eqCall).toBeTruthy();
    expect(eqCall.args[0]).toBe("month");

    const insertCall = monthlyCalls.find((c) => c.method === "insert");
    expect(insertCall).toBeTruthy();

    // delete must come before insert
    const deleteIdx = monthlyCalls.findIndex((c) => c.method === "delete");
    const insertIdx = monthlyCalls.findIndex((c) => c.method === "insert");
    expect(deleteIdx).toBeLessThan(insertIdx);
  });

  it("skips the dedup delete when there are no competitor rows", async () => {
    const sheets = [{ name: "Notes", rows: [{ Note: "hello" }] }];
    await importMarketingWorkbook(sheets, { fileName: "test.xlsx" });

    const calls = (globalThis as any).__importCalls as any[];
    const monthlyCalls = calls.filter((c) => c.table === "competitor_monthly");
    expect(monthlyCalls.length).toBe(0);
  });
});
