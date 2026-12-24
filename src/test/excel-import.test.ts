import { describe, expect, it } from "vitest";

import {
  classifySheet,
  countryCode,
  detectHeaderRow,
  inspectSheets,
  mapBusinessProfileRows,
  mapCampaignRows,
  mapChannelRows,
  mapCompetitorRows,
  mapExpenseRows,
  mapLeadRows,
  mapSeoAppearanceRows,
  mapSeoCountryRows,
  mapSeoDailyRows,
  mapSeoDeviceRows,
  mapSeoFilterRows,
  mapSeoPageRows,
  mapSeoQueryRows,
  seoSheetKind,
  mapSocialRows,
  mapWebRows,
  normalizeWorkbookRow,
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
    expect(preflight.readyCount).toBe(2);
    expect(preflight.warnings.some((w) => w.includes("Notes"))).toBe(true);
    expect(preflight.warnings.some((w) => w.includes("Search Keywords"))).toBe(true);
  });

  it("is not ready when no sheet has importable rows", () => {
    const preflight = inspectSheets([{ name: "Notes", rows: [{ Note: "hello" }] }]);
    expect(preflight.ready).toBe(false);
    expect(preflight.readyCount).toBe(0);
  });
});

describe("Workbook master sheet mapping", () => {
  it("classifies the master workbook sheet names", () => {
    expect(classifySheet("Google Campaign Monthly")).toBe("campaigns");
    expect(classifySheet("Google Country")).toBe("campaigns");
    expect(classifySheet("Meta Gender")).toBe("campaigns");
    expect(classifySheet("Meta Age")).toBe("campaigns");
    expect(classifySheet("Facebook Content")).toBe("social");
    expect(classifySheet("Instagram Content")).toBe("social");
    expect(classifySheet("Stories Content")).toBe("social");
    expect(classifySheet("YouTube Content")).toBe("social");
    expect(classifySheet("LinkedIn Monthly")).toBe("social");
    expect(classifySheet("GA4 Landing Pages")).toBe("web");
    expect(classifySheet("SEO Queries")).toBe("keywords");
    expect(classifySheet("WhatsApp Campaign")).toBe("leads");
    expect(classifySheet("Business Profile")).toBe("leads");
    expect(classifySheet("LinkedIn competitors")).toBe("competitors");
    expect(classifySheet("Expenses")).toBe("summary");
    expect(classifySheet("Monthly master")).toBe("summary");
    expect(classifySheet("Boost billing")).toBe("summary");
  });

  it("recognises every sheet in the attached master workbook", () => {
    const sheets = [
      "Expenses",
      "Monthly master",
      "Boost billing",
      "Google monthly",
      "Meta monthly",
      "Google campaigns",
      "Google campaign types",
      "Google countries",
      "Meta campaigns",
      "Meta countries",
      "Meta platforms",
      "Meta gender",
      "Meta age",
      "Meta objectives",
      "Google ad types",
      "Google asset groups",
      "Google conversion actions",
      "Facebook content types",
      "Facebook content",
      "Instagram content types",
      "Instagram content",
      "Stories content types",
      "Stories content",
      "YouTube content",
      "YouTube geography",
      "YouTube traffic",
      "YouTube formats",
      "GA4 channels",
      "GA4 sources",
      "GA4 acquisition",
      "GA4 pages",
      "GA4 age gender",
      "GA4 countries",
      "GA4 events",
      "GA4 landing",
      "SEO Chart",
      "SEO Queries",
      "SEO Pages",
      "SEO Countries",
      "SEO Devices",
      "SEO Search appearance",
      "SEO Filters",
      "Business profiles",
      "WhatsApp campaigns",
      "LinkedIn monthly",
      "LinkedIn competitors",
    ];
    expect(sheets.filter((name) => classifySheet(name) === "unknown")).toEqual([]);
  });

  it("maps month names, abbreviated headers and aggregate sheets", () => {
    const monthly = mapChannelRows(
      [
        {
          Month: "Jan",
          "Spend AED": 13843.24,
          Impressions: 975932,
          Clicks: 17788,
          Conversions: 5397,
          "Conversion value": 26715.08,
        },
      ],
      "Google monthly",
    );
    expect(monthly.rows[0]).toMatchObject({
      date: "2026-01-01",
      campaign_code: "AUTO-GOOGLEMONTHLY",
      platform: "google_ads",
      spend: 13843.24,
      impressions: 975932,
      clicks: 17788,
      conversions: 5397,
      revenue: 26715.08,
    });

    const countries = mapChannelRows(
      [{ "Matched location": "United Arab Emirates", Cost: 100, "Impr.": 500, Clicks: 20 }],
      "Google countries",
    );
    expect(countries.rows[0]).toMatchObject({
      campaign_code: "AUTO-GOOGLECOUNTRIES",
      country_code: "AE",
      platform: "google_ads",
      spend: 100,
      impressions: 500,
    });

    const meta = mapChannelRows(
      [
        {
          Month: "Feb",
          "Amount spent (AED)": 8394.74,
          Impressions: 5375578,
          "Clicks (all)": 13665,
          "Link clicks": 7113,
          "Messaging conversations started": 412,
        },
      ],
      "Meta monthly",
    );
    expect(meta.rows[0]).toMatchObject({
      date: "2026-02-01",
      campaign_code: "AUTO-METAMONTHLY",
      platform: "meta_ads",
      spend: 8394.74,
      clicks: 13665,
      conversions: 412,
    });
  });

  it("maps GA4 aggregate pages and YouTube rows, and reads SEO sheets", () => {
    const pages = mapWebRows(
      [
        {
          "Page path and screen class": "/products",
          Views: 39715,
          "Active users": 17727,
          "New users": 5000,
          "Key events": 20880,
          "Average online active user engagement time": 32.87,
        },
      ],
      "GA4 pages",
    );
    expect(pages.rows[0]).toMatchObject({
      country_code: "AE",
      source: "/products",
      pageviews: 39715,
      users: 17727,
      new_users: 5000,
      conversions: 20880,
    });

    const social = mapSocialRows(
      [
        {
          Content: "Total",
          "Video title": "",
          Views: 130408,
        },
        {
          Content: "abc123",
          "Video title": "Sharjah pump reel",
          "Video publish time": "Apr 13, 2026",
          Views: 1638,
          Likes: 27,
          "Comments added": 5,
        },
        {
          Content: "no-date-id",
          "Video title": "Short video",
          Views: 100,
        },
      ],
      "YouTube content",
    );
    expect(social.skipped).toBe(1);
    expect(social.rows[0]).toMatchObject({
      platform: "youtube",
      content: "Sharjah pump reel",
      video_views: 1638,
      likes: 27,
      comments: 5,
    });
    expect(social.rows[1]).toMatchObject({ platform: "youtube", content: "Short video" });

    const queries = mapSeoQueryRows([
      { "Top queries": "prakash pump", Clicks: 1485, Impressions: 5404, Position: 1.23 },
    ]);
    expect(queries.rows[0]).toMatchObject({
      keyword: "prakash pump",
      clicks: 1485,
      impressions: 5404,
      position: 1.23,
    });
    const daily = mapSeoDailyRows([
      { Date: "2026-01-01", Clicks: 48, Impressions: 1954, Position: 9.6 },
    ]);
    expect(daily.rows[0]).toEqual({
      date: "2026-01-01",
      clicks: 48,
      impressions: 1954,
      position: 9.6,
    });
  });

  it("maps all seven SEO Search Console sheets", () => {
    expect(seoSheetKind("SEO Chart")).toBe("chart");
    expect(seoSheetKind("SEO Queries")).toBe("queries");
    expect(seoSheetKind("SEO Pages")).toBe("pages");
    expect(seoSheetKind("SEO Countries")).toBe("countries");
    expect(seoSheetKind("SEO Devices")).toBe("devices");
    expect(seoSheetKind("SEO Search appearance")).toBe("appearance");
    expect(seoSheetKind("SEO Filters")).toBe("filters");

    const pages = mapSeoPageRows([
      { "Top pages": "https://www.prakashpump.com/", Clicks: 7133, Impressions: 188139, CTR: 0.0379, Position: 8.3 },
    ]);
    expect(pages.rows[0]).toMatchObject({
      dataset: "seo_pages",
      dimension: "page",
      label: "https://www.prakashpump.com/",
      clicks: 7133,
      impressions: 188139,
      ctr: 0.0379,
      position: 8.3,
    });

    const countries = mapSeoCountryRows([
      { Country: "United Arab Emirates", Clicks: 7937, Impressions: 169591, CTR: 0.0468, Position: 7.58 },
    ]);
    expect(countries.rows[0]).toMatchObject({
      dataset: "seo_countries",
      label: "United Arab Emirates",
      country_code: "AE",
      clicks: 7937,
    });

    const devices = mapSeoDeviceRows([
      { Device: "Mobile", Clicks: 12416, Impressions: 747621, Position: 6.49 },
    ]);
    expect(devices.rows[0]).toMatchObject({
      dataset: "seo_devices",
      label: "mobile",
      clicks: 12416,
    });

    const appearance = mapSeoAppearanceRows([
      { "Search Appearance": "Product snippets", Clicks: 0, Impressions: 4, Position: 4.5 },
    ]);
    expect(appearance.rows[0]).toMatchObject({
      dataset: "seo_search_appearance",
      label: "Product snippets",
      impressions: 4,
    });

    const filters = mapSeoFilterRows([
      { Filter: "Search type", Value: "Web (text-based)" },
      { Filter: "Date", Value: "Jan 1, 2026-Nov 30, 2026" },
    ]);
    expect(filters.rows).toHaveLength(2);
    expect(filters.rows[0]).toMatchObject({
      dataset: "seo_filters",
      dimension: "filter",
      label: "Search type",
      value: "Web (text-based)",
    });
  });

  it("maps expense rows and skips the total row", () => {
    const { rows, skipped } = mapExpenseRows([
      {
        Expense: "Google Ads",
        Category: "Paid advertising",
        Currency: "AED",
        "Unit amount": 146762.78,
        Occurrences: 1,
        Basis: "Actual export",
        "FX to AED": 1,
        "Total AED": 146762.78,
      },
      {
        Expense: "ChatGPT",
        Category: "Software",
        Currency: "USD",
        "Unit amount": 20,
        Occurrences: 11,
        Basis: "Assumed monthly",
        "FX to AED": 3.6725,
        "Total AED": 807.95,
      },
      {
        Expense: "WhatsApp Marketing",
        Category: "Excluded",
        Currency: "AED",
        "Unit amount": null,
        Basis: "Not included by request",
        "FX to AED": 1,
        "Total AED": null,
      },
      { Expense: "TOTAL RECORDED AED", "Total AED": 309023.49 },
    ]);
    expect(skipped).toBe(1);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      expense: "Google Ads",
      category: "Paid advertising",
      currency: "AED",
      total_aed: 146762.78,
    });
    expect(rows[1]).toMatchObject({
      expense: "ChatGPT",
      occurrences: 11,
      fx_to_aed: 3.6725,
      total_aed: 807.95,
    });
    expect(rows[2]).toMatchObject({ category: "Excluded", total_aed: null });
  });

  it("normalises API-style workbook rows and skips title rows", () => {
    expect(normalizeWorkbookRow({ "Campaign name": "Oman", "Spend USD": 100 })).toMatchObject({
      campaign_name: "Oman",
      spend_aed: 367.25,
    });
    const matrix = [
      ["PRAKASH PUMP | MARKETING INVESTMENT", "PRAKASH PUMP | MARKETING INVESTMENT"],
      ["Expense", "Category", "Currency", "Total AED"],
      ["Google Ads", "Paid advertising", "AED", 146762.78],
    ];
    expect(detectHeaderRow(matrix)).toBe(1);
  });

  it("maps Google ad rows using sheet platform, month and campaign aliases", () => {
    const { rows, skipped } = mapChannelRows(
      [
        {
          "Campaign name": "Monsoon Pumps",
          Month: "2026-02",
          Country: "AE",
          "Amount spent (AED)": 1000,
          Impressions: 5000,
          Clicks: 100,
          "Messaging conversations started": 4,
        },
      ],
      "Google Campaign Monthly",
    );
    expect(skipped).toBe(0);
    expect(rows[0]).toMatchObject({
      date: "2026-02-01",
      campaign_code: "AUTO-MONSOONPUMPS",
      country_code: "AE",
      platform: "google_ads",
      spend: 1000,
      impressions: 5000,
      clicks: 100,
      conversions: 4,
    });
  });

  it("maps campaign rows without a code and with Meta platform fallback", () => {
    const { rows, skipped } = mapCampaignRows(
      [{ Campaign: "Monsoon Pumps", Month: "2026-02", "Budget (USD)": 100 }],
      "Meta Campaign Monthly",
    );
    expect(skipped).toBe(0);
    expect(rows[0]).toMatchObject({
      code: "AUTO-MONSOONPUMPS",
      name: "Monsoon Pumps",
      start_date: "2026-02-01",
      end_date: "2026-02-28",
      budget: 367.25,
      platforms: ["meta_ads"],
    });
  });

  it("maps social content rows using sheet platform and post aliases", () => {
    const { rows, skipped } = mapSocialRows(
      [
        {
          "Post ID": "p1",
          Content: "Pump reel",
          "Publish Time": "2026-02-10T09:30:00Z",
          Impressions: 900,
          Views: 500,
          "Link clicks": 12,
        },
      ],
      "YouTube Content",
    );
    expect(skipped).toBe(0);
    expect(rows[0]).toMatchObject({
      platform: "youtube",
      content: "Pump reel",
      published_at: "2026-02-10T09:30:00.000Z",
      impressions: 900,
      video_views: 500,
      clicks: 12,
    });
  });
});

describe("USD to AED workbook conversion", () => {
  it("converts USD headers, USD cell text and Currency columns; keeps AED values", () => {
    const { rows } = mapChannelRows([
      {
        Date: "2026-02-10",
        Campaign: "CMP-01",
        Country: "AE",
        Platform: "Google",
        "Cost (USD)": 100,
      },
      {
        Date: "2026-02-10",
        Campaign: "CMP-01",
        Country: "AE",
        Platform: "Google",
        "Spend USD": 50,
      },
      {
        Date: "2026-02-10",
        Campaign: "CMP-01",
        Country: "AE",
        Platform: "Google",
        "Amount spent (AED)": 100,
      },
      {
        Date: "2026-02-10",
        Campaign: "CMP-01",
        Country: "AE",
        Platform: "Google",
        "Reference AED": "USD 10",
      },
      {
        Date: "2026-02-10",
        Campaign: "CMP-01",
        Country: "AE",
        Platform: "Google",
        Spend: 100,
        Currency: "USD",
      },
      {
        Date: "2026-02-10",
        Campaign: "CMP-01",
        Country: "AE",
        Platform: "Google",
        "Cost ($)": 10,
      },
    ]);
    expect(rows.map((r) => r.spend)).toEqual([367.25, 183.625, 100, 36.725, 367.25, 36.725]);
  });
});

describe("Business profile and competitor mapping", () => {
  it("maps business profile rows with views, calls and clicks", () => {
    const { rows, skipped } = mapBusinessProfileRows([
      {
        "Business name": "Prakash Pump Sharjah",
        "Profile views": 1200,
        "Search views": 800,
        "Maps views": 400,
        Calls: 30,
        Directions: 15,
        "Website clicks": 25,
      },
      { "Business name": "" },
    ]);
    expect(skipped).toBe(1);
    expect(rows[0]).toEqual({
      name: "Prakash Pump Sharjah",
      profile_views: 1200,
      search_views: 800,
      maps_views: 400,
      calls: 30,
      directions: 15,
      website_clicks: 25,
    });
  });

  it("maps competitor rows with followers, reactions and posts", () => {
    const { rows, skipped } = mapCompetitorRows([
      { Name: "Rival Pump", Followers: 5000, Reactions: 120, Posts: 8 },
      { Name: "" },
    ]);
    expect(skipped).toBe(1);
    expect(rows[0]).toEqual({
      name: "Rival Pump",
      followers: 5000,
      new_followers: 0,
      posts: 8,
      reactions: 120,
      comments: 0,
    });
  });
});
