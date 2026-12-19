import { describe, expect, it } from "vitest";

import {
  classifySheet,
  countryCode,
  inspectSheets,
  mapCampaignRows,
  mapChannelRows,
  mapLeadRows,
  mapWebRows,
} from "@/lib/excel-import";
import { canUploadExcel, type AppRole } from "@/lib/permissions";

describe("canUploadExcel", () => {
  it("always grants administrators the flag, even when it is unset", () => {
    expect(canUploadExcel(["admin"], false)).toBe(true);
    expect(canUploadExcel(["admin"])).toBe(true);
    expect(canUploadExcel(["viewer", "admin"], false)).toBe(true);
  });

  it("needs the ticketed flag for every other role", () => {
    const roles: AppRole[] = ["manager"];
    expect(canUploadExcel(roles, true)).toBe(true);
    expect(canUploadExcel(roles, false)).toBe(false);
    expect(canUploadExcel(["analyst"])).toBe(false);
    expect(canUploadExcel([], true)).toBe(true);
  });
});

describe("Excel sheet classification", () => {
  it("maps sheet names to the five marketing areas", () => {
    expect(classifySheet("Paid Campaigns Google Meta")).toBe("campaigns");
    expect(classifySheet("Social Media Posts")).toBe("social");
    expect(classifySheet("GA4 Web Traffic")).toBe("web");
    expect(classifySheet("Search Keywords GSC")).toBe("keywords");
    expect(classifySheet("CRM Leads")).toBe("leads");
    expect(classifySheet("Notes")).toBe("unknown");
  });

  it("reads two-letter codes and common country names", () => {
    expect(countryCode("in")).toBe("IN");
    expect(countryCode("India")).toBe("IN");
    expect(countryCode("United Arab Emirates")).toBe("AE");
    expect(countryCode("Atlantis")).toBe("");
  });
});

describe("Excel row mapping", () => {
  it("maps campaign rows and normalises status, country and platform", () => {
    const { rows, skipped } = mapCampaignRows([
      {
        "Campaign Code": "CMP-01",
        "Campaign Name": "Monsoon Pumps",
        Status: "active",
        "Start Date": "2026-01-01",
        "End Date": "2026-03-31",
        Budget: "1,50,000",
        Countries: "India, AE",
        Platform: "Google Ads",
        "Target Leads": 250,
      },
      { "Campaign Name": "Missing code" },
    ]);
    expect(skipped).toBe(1);
    expect(rows).toEqual([
      {
        code: "CMP-01",
        name: "Monsoon Pumps",
        objective: "Leads",
        status: "Active",
        start_date: "2026-01-01",
        end_date: "2026-03-31",
        budget: 150000,
        countries: ["IN", "AE"],
        platforms: ["google_ads"],
        target_leads: 250,
        description: null,
      },
    ]);
  });

  it("maps ad daily rows to channel_daily_metrics input", () => {
    const { rows, skipped } = mapChannelRows([
      {
        Date: "2026-02-10",
        Campaign: "CMP-01",
        Country: "IN",
        Platform: "Meta Ads",
        Impressions: 1200,
        Clicks: 30,
        Spend: 450.5,
      },
      { Date: "2026-02-10", Platform: "Google" },
    ]);
    expect(skipped).toBe(1);
    expect(rows[0]).toMatchObject({
      date: "2026-02-10",
      campaign_code: "CMP-01",
      country_code: "IN",
      platform: "meta_ads",
      impressions: 1200,
      clicks: 30,
      spend: 450.5,
      revenue: 0,
    });
  });

  it("maps GA4 rows and turns percentage bounce rates into fractions", () => {
    const { rows } = mapWebRows([
      {
        Date: "2026-02-11",
        Country: "India",
        Source: "Organic Search",
        Sessions: 140,
        Users: 110,
        "Bounce Rate": "42%",
        "Avg Session Duration": "1:30",
      },
    ]);
    expect(rows[0]).toMatchObject({
      date: "2026-02-11",
      country_code: "IN",
      source: "Organic Search",
      sessions: 140,
      users: 110,
      bounce_rate: 0.42,
      avg_session_sec: 90,
    });
  });

  it("maps lead rows and drops rows without a name or known country", () => {
    const { rows, skipped } = mapLeadRows([
      { Name: "Asha Rao", Company: "Rao Farms", Country: "IN", Email: "asha@example.com" },
      { Company: "No name", Country: "IN" },
      { Name: "Foreign", Country: "Atlantis" },
    ]);
    expect(skipped).toBe(2);
    expect(rows[0]).toMatchObject({
      full_name: "Asha Rao",
      company: "Rao Farms",
      country_code: "IN",
      email: "asha@example.com",
      stage: "New",
    });
  });

  it("reports ready counts and warns on unknown or keyword sheets", () => {
    const preflight = inspectSheets([
      {
        name: "CRM Leads",
        rows: [{ Name: "Asha Rao", Country: "IN" }],
      },
      { name: "Search Keywords GSC", rows: [{ Query: "submersible pump" }] },
      { name: "Notes", rows: [{ Note: "hello" }] },
    ]);
    expect(preflight.ready).toBe(true);
    expect(preflight.readyCount).toBe(1);
    expect(preflight.warnings.some((w) => w.includes("Notes"))).toBe(true);
    expect(preflight.warnings.some((w) => w.includes("Search Keywords"))).toBe(true);
  });

  it("is not ready when no sheet has importable rows", () => {
    const preflight = inspectSheets([{ name: "Notes", rows: [{ Note: "hello" }] }]);
    expect(preflight.ready).toBe(false);
    expect(preflight.readyCount).toBe(0);
  });
});
