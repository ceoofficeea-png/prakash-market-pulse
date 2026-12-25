import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SYNC_SECRET_HEADER, authenticateCronRequest } from "@/integrations/supabase/cron-auth";
import {
  allowedConnectorHosts,
  assertAllowedConnectorUrl,
  fetchGuarded,
  OutboundUrlError,
} from "@/lib/connectors/url-guard.server";
import {
  aggregateDate,
  classifySheet,
  isUnknownDate,
  mapCompetitorRows,
  mapMonthlyMasterRows,
  mapWorkbookMetricRows,
  mapChannelRows,
  sheetSpec,
  UNKNOWN_DATE,
  USD_TO_AED,
  WORKBOOK_SHEET_SPECS,
  WORKBOOK_REPORTING_YEAR,
  detectReportingYear,
  mapLinkedInMonthlyRows,
  mapWhatsAppCampaignLeads,
} from "@/lib/excel-import";
import { isTaskDone } from "@/lib/format";
import { validateMetaOwnership } from "@/lib/meta-sync.server";
import {
  summariseMonthlyMaster,
  totalAedSpend,
  youtubeSubscriberGrowth,
} from "@/lib/monthly-metrics";
import { allowedModules, can } from "@/lib/permissions";
import { cleanConnectorConfig } from "@/lib/connectors/credentials.server";

const ROOT = path.resolve(__dirname, "../..");

describe("connector SSRF protection", () => {
  it("allows only the company HTTPS domain and its subdomains", () => {
    expect(() => assertAllowedConnectorUrl("https://prakashpump.com/")).not.toThrow();
    expect(() => assertAllowedConnectorUrl("https://www.prakashpump.com/api/feed")).not.toThrow();
    expect(allowedConnectorHosts()).toEqual(["prakashpump.com"]);
  });

  it("rejects HTTP, non-443 ports, IP literals, localhost and private ranges", () => {
    for (const url of [
      "http://prakashpump.com/",
      "https://prakashpump.com:8443/",
      "https://127.0.0.1/",
      "https://10.0.0.1/",
      "https://169.254.169.254/latest",
      "https://[::1]/",
      "https://localhost/",
      "https://prakashpump.com.evil.test/",
      "https://notprakashpump.com/",
      "https://user:pass@prakashpump.com/",
      "file:///etc/passwd",
    ]) {
      expect(() => assertAllowedConnectorUrl(url), url).toThrow(OutboundUrlError);
    }
  });

  it("ignores CONNECTOR_ALLOWED_HOSTS so env vars cannot add hosts", () => {
    const previous = process.env["CONNECTOR_ALLOWED_HOSTS"];
    process.env["CONNECTOR_ALLOWED_HOSTS"] = "evil.test";
    try {
      expect(allowedConnectorHosts()).toEqual(["prakashpump.com"]);
      expect(() => assertAllowedConnectorUrl("https://evil.test/")).toThrow(OutboundUrlError);
    } finally {
      if (previous === undefined) delete process.env["CONNECTOR_ALLOWED_HOSTS"];
      else process.env["CONNECTOR_ALLOWED_HOSTS"] = previous;
    }
  });

  it("rejects cross-origin and host-changing redirects before following them", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(null, { status: 302, headers: { location: "https://evil.test/steal" } }),
      );
    vi.stubGlobal("fetch", fetchMock);
    await expect(
      fetchGuarded("https://prakashpump.com/feed", { headers: { authorization: "Bearer secret" } }),
    ).rejects.toThrow(OutboundUrlError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.redirect).toBe("manual");
    vi.unstubAllGlobals();
  });

  it("allows same-origin redirects and limits redirect hops", async () => {
    const ok = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, { status: 301, headers: { location: "https://prakashpump.com/feed2" } }),
      )
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", ok);
    const res = await fetchGuarded("https://prakashpump.com/feed");
    expect(res.status).toBe(200);

    const loop = vi.fn().mockImplementation(
      async () => new Response(null, { status: 302, headers: { location: "https://prakashpump.com/loop" } }),
    );
    vi.stubGlobal("fetch", loop);
    await expect(fetchGuarded("https://prakashpump.com/loop", {}, 2)).rejects.toThrow(
      /too many redirects/i,
    );
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});

describe("task approval rules", () => {
  it("counts a task done only when Done and approved", () => {
    expect(isTaskDone({ status: "Done", approval_status: "approved" })).toBe(true);
    expect(isTaskDone({ status: "Done", approval_status: "pending" })).toBe(false);
    expect(isTaskDone({ status: "Done", approval_status: "rejected" })).toBe(false);
    expect(isTaskDone({ status: "Done", approval_status: "none" })).toBe(false);
    expect(isTaskDone({ status: "Done", approval_status: null })).toBe(false);
    expect(isTaskDone({ status: "In Progress", approval_status: "approved" })).toBe(false);
  });
});

describe("Meta account ownership validation", () => {
  const discovered = {
    pages: [{ id: "111111111", instagram: { id: "222222222" } }],
    instagram: [{ id: "222222222" }],
    adAccounts: [{ id: "act_333333333" }],
  };

  it("accepts IDs discovered through the connected token", () => {
    expect(
      validateMetaOwnership(
        { pageId: "111111111", instagramAccountId: "222222222", adAccountId: "333333333" },
        discovered,
      ),
    ).toEqual({ ok: true });
  });

  it("rejects arbitrary Page, Instagram and Ad Account IDs", () => {
    expect(validateMetaOwnership({ pageId: "999999999" }, discovered).ok).toBe(false);
    expect(validateMetaOwnership({ instagramAccountId: "888888888" }, discovered).ok).toBe(false);
    expect(validateMetaOwnership({ adAccountId: "999999999" }, discovered).ok).toBe(false);
    expect(validateMetaOwnership({ pageId: "abc" }, discovered).ok).toBe(false);
  });

  it("rejects an Instagram ID that is not linked to a discovered Page", () => {
    expect(
      validateMetaOwnership(
        { instagramAccountId: "444444444" },
        { pages: [{ id: "111111111", instagram: { id: "222222222" } }], adAccounts: [] },
      ).ok,
    ).toBe(false);
  });
});

describe("scheduled sync authentication and route", () => {
  const secret = "test-sync-secret-123";
  const original = process.env["SYNC_CRON_SECRET"];

  afterEach(() => {
    if (original === undefined) delete process.env["SYNC_CRON_SECRET"];
    else process.env["SYNC_CRON_SECRET"] = original;
  });

  it("returns 401 when the secret header is missing or wrong and allows the right secret", async () => {
    process.env["SYNC_CRON_SECRET"] = secret;
    expect((await authenticateCronRequest(new Request("http://x/api/public/sync", { method: "POST" })))?.status).toBe(401);
    expect(
      (
        await authenticateCronRequest(
          new Request("http://x/api/public/sync", {
            method: "POST",
            headers: { [SYNC_SECRET_HEADER]: "wrong" },
          }),
        )
      )?.status,
    ).toBe(401);
    expect(
      await authenticateCronRequest(
        new Request("http://x/api/public/sync", {
          method: "POST",
          headers: { [SYNC_SECRET_HEADER]: secret },
        }),
      ),
    ).toBeNull();
  });

  it("returns 500 when the server secret is not configured", async () => {
    delete process.env["SYNC_CRON_SECRET"];
    const res = await authenticateCronRequest(
      new Request("http://x/api/public/sync", { method: "POST", headers: { [SYNC_SECRET_HEADER]: secret } }),
    );
    expect(res?.status).toBe(500);
  });
});

describe("Excel workbook import completeness", () => {
  it("recognises all 46 workbook sheets", () => {
    expect(WORKBOOK_SHEET_SPECS).toHaveLength(46);
    const names = new Set(WORKBOOK_SHEET_SPECS.map((s) => s.name));
    expect(names.size).toBe(46);
    for (const spec of WORKBOOK_SHEET_SPECS) {
      expect(classifySheet(spec.name), spec.name).not.toBe("unknown");
      expect(sheetSpec(spec.name)?.name).toBe(spec.name);
    }
  });

  const monthlyRows = [
    { Month: "Jan", "Google spend AED": 13843.24, "Meta spend AED": 9750.32, "Boost INR": 0, "Boost AED": 0, "Paid spend AED": 23593.56, "Total publications": 87, "Google impressions": 975932, "Meta impressions": 8168396, "Google clicks": 17788, "Meta link clicks": 10652, "FB views": 6128195, "IG views": 394978, "YT views": 1334, "FB follows": 59, "IG follows": 70, "FB posts": 12, "IG posts": 10, "IG stories": 43, "YT uploads": 10, "LinkedIn posts": 12, "SEO clicks": 1781, "SEO impressions": 77327, "WA campaigns": 0, "WA targeted": 0, "WA delivered": 0, "WA read": 0 },
    { Month: "Mar", "Google spend AED": 16674.28, "Meta spend AED": 6511.34, "Boost INR": 0, "Boost AED": 0, "Paid spend AED": 23185.62, "Total publications": 95, "Google impressions": 1402839, "Meta impressions": 9141718, "Google clicks": 43317, "Meta link clicks": 11157, "FB views": 6720358, "IG views": 898383, "YT views": 86051, "FB follows": 36, "IG follows": 597, "FB posts": 21, "IG posts": 22, "IG stories": 29, "YT uploads": 2, "LinkedIn posts": 21, "SEO clicks": 1978, "SEO impressions": 87401, "WA campaigns": 3, "WA targeted": 105, "WA delivered": 95, "WA read": 94 },
    { Month: "Jun", "Google spend AED": 15141.51, "Meta spend AED": 11532.84, "Boost INR": 16487.94, "Boost AED": 654.13, "Paid spend AED": 27328.48, "Total publications": 88, "Google impressions": 69575, "Meta impressions": 14747920, "Google clicks": 6646, "Meta link clicks": 13061, "FB views": 11807340, "IG views": 1570946, "YT views": 6113, "FB follows": 108, "IG follows": 276, "FB posts": 28, "IG posts": 23, "IG stories": 24, "YT uploads": 13, "LinkedIn posts": 0, "SEO clicks": 1916, "SEO impressions": 81943, "WA campaigns": 0, "WA targeted": 0, "WA delivered": 0, "WA read": 0 },
    { Month: "Dec" },
    { Month: "YTD total", "Google spend AED": 146762.79, "Meta spend AED": 153786.17, "Boost INR": 118270.85, "Boost AED": 4692.18, "Paid spend AED": 305241.14, "Total publications": 930, "FB follows": 824, "IG follows": 3773 },
  ];

  it("maps all 27 Monthly master fields and skips the YTD and empty rows", () => {
    const mapped = mapMonthlyMasterRows(monthlyRows, { reportingYear: 2026 });
    expect(mapped.rows).toHaveLength(3);
    expect(mapped.skipped).toBe(2);
    expect(mapped.skippedReasons?.some((r) => /YTD/i.test(r))).toBe(true);
    const jun = mapped.rows.find((r) => r.month_name === "JUN")!;
    expect(jun.month).toBe("2026-06-01");
    expect(jun.boost_inr).toBe(16487.94);
    expect(jun.boost_aed).toBe(654.13);
    expect(jun.fb_follows).toBe(108);
    expect(jun.ig_follows).toBe(276);
    expect(jun.wa_read).toBe(0);
    expect(Object.keys(jun)).toEqual(
      expect.arrayContaining([
        "month","reporting_year","month_number","month_name",
        "google_spend_aed","meta_spend_aed","boost_inr","boost_aed","paid_spend_aed","total_publications",
        "google_impressions","meta_impressions","google_clicks","meta_link_clicks",
        "fb_views","ig_views","yt_views","fb_follows","ig_follows","fb_posts","ig_posts",
        "ig_stories","yt_uploads","linkedin_posts","seo_clicks","seo_impressions",
        "wa_campaigns","wa_targeted","wa_delivered","wa_read",
      ]),
    );
  });

  it("reconciles follower totals from the real workbook monthly rows (FB 824, IG 3773)", () => {
    // Use the actual Jan-Nov Monthly master values from the source workbook.
    const workbookMonths: [string, number, number][] = [
      ["Jan", 59, 70], ["Feb", 63, 85], ["Mar", 36, 597], ["Apr", 42, 95],
      ["May", 48, 74], ["Jun", 108, 276], ["Jul", 119, 668], ["Aug", 110, 775],
      ["Sep", 89, 529], ["Oct", 78, 310], ["Nov", 72, 294],
    ];
    const rows = workbookMonths.map(([Month, fb, ig]) => ({ Month, "FB follows": fb, "IG follows": ig }));
    rows.push({ Month: "YTD total", "FB follows": 824, "IG follows": 3773 } as never);
    const mapped = mapMonthlyMasterRows(rows, { reportingYear: 2026 });
    expect(mapped.rows).toHaveLength(11);
    expect(mapped.rows.reduce((s, r) => s + r.fb_follows, 0)).toBe(824);
    expect(mapped.rows.reduce((s, r) => s + r.ig_follows, 0)).toBe(3773);
    // The YTD row is not an extra month.
    expect(mapped.rows.some((r) => r.fb_follows === 824)).toBe(false);
  });

  it("uses the workbook reporting year and never today's date", () => {
    const year = detectReportingYear([
      { name: "SEO Chart", rows: [{ Date: "2026-01-01", Clicks: 48 }] },
    ]);
    expect(year).toBe(WORKBOOK_REPORTING_YEAR);
    expect(aggregateDate()).toBe(UNKNOWN_DATE);
    expect(isUnknownDate(UNKNOWN_DATE)).toBe(true);
    const rows = mapChannelRows([{ "Matched location": "Oman", Cost: 10, "Impr.": 5, Clicks: 1 }], "Google countries");
    expect(isUnknownDate(rows.rows[0]?.date)).toBe(true);
  });

  it("keeps all workbook sheet columns in structured metric rows with stable keys", () => {
    const rows = [
      { "Campaign Name": "Eid", "Sent Count": 500, "Seen Count": 180, "Failed Count": 2 },
    ];
    const first = mapWorkbookMetricRows("WhatsApp campaigns", rows, { reportingYear: 2026 });
    const second = mapWorkbookMetricRows("WhatsApp campaigns", rows, { reportingYear: 2026 });
    expect(first.rows[0]?.metrics).toMatchObject({ "Sent Count": 500, "Seen Count": 180, "Failed Count": 2 });
    expect(first.rows[0]?.dimensions).toMatchObject({ "Campaign Name": "Eid" });
    expect(first.rows[0]?.row_key).toBe(second.rows[0]?.row_key);
    expect(first.rows[0]?.module).toBe("campaigns");
    // WhatsApp delivery metrics are not CRM leads.
    expect(mapWhatsAppCampaignLeads(rows).rows).toEqual([]);
  });

  it("keeps competitor reactions, comments and post counts without mapping them to visits/products", () => {
    const rows = [{ Company: "Rival", Followers: 5000, "New followers": 120, Posts: 8, Reactions: 300, Comments: 12 }];
    const mapped = mapCompetitorRows(rows);
    expect(mapped.rows[0]).toMatchObject({ followers: 5000, new_followers: 120, posts: 8, reactions: 300, comments: 12 });
    const metric = mapWorkbookMetricRows("LinkedIn competitors", rows, { reportingYear: 2026 });
    expect(metric.rows[0]?.metrics).toMatchObject({ Followers: 5000, "New followers": 120, Posts: 8, Reactions: 300, Comments: 12 });
  });

  it("retains LinkedIn page views and posts and converts USD at the fixed rate", () => {
    const linkedin = mapLinkedInMonthlyRows(
      [{ Month: "Jan", Posts: 10, Impressions: 5000, Clicks: 90, "New followers": 20, "Page views": 700 }],
      2026,
    );
    expect(linkedin.rows[0]).toMatchObject({ date: "2026-01-01", posts: 10, page_views: 700, new_followers: 20 });
    expect(USD_TO_AED).toBe(3.6725);
  });
});

describe("dashboard aggregation and module access", () => {
  const rows = [
    { reporting_year: 2026, month_number: 1, month_name: "JAN", google_spend_aed: 100, meta_spend_aed: 50, boost_aed: 10, paid_spend_aed: 160, total_publications: 10, google_impressions: 1000, meta_impressions: 2000, google_clicks: 100, meta_link_clicks: 50, fb_views: 500, ig_views: 400, yt_views: 100, fb_follows: 59, ig_follows: 70, fb_posts: 2, ig_posts: 3, ig_stories: 1, yt_uploads: 1, linkedin_posts: 1, seo_clicks: 10, seo_impressions: 100, wa_campaigns: 1, wa_targeted: 10, wa_delivered: 9, wa_read: 5 },
    // Duplicate same month/source must not double count.
    { reporting_year: 2026, month_number: 1, month_name: "JAN", google_spend_aed: 100, meta_spend_aed: 50, boost_aed: 10, paid_spend_aed: 160, total_publications: 10, google_impressions: 1000, meta_impressions: 2000, google_clicks: 100, meta_link_clicks: 50, fb_views: 500, ig_views: 400, yt_views: 100, fb_follows: 59, ig_follows: 70, fb_posts: 2, ig_posts: 3, ig_stories: 1, yt_uploads: 1, linkedin_posts: 1, seo_clicks: 10, seo_impressions: 100, wa_campaigns: 1, wa_targeted: 10, wa_delivered: 9, wa_read: 5 },
    { reporting_year: 2026, month_number: 2, month_name: "FEB", google_spend_aed: 200, meta_spend_aed: 100, boost_aed: 20, paid_spend_aed: 320, total_publications: 20, google_impressions: 3000, meta_impressions: 4000, google_clicks: 200, meta_link_clicks: 100, fb_views: 1000, ig_views: 800, yt_views: 200, fb_follows: 60, ig_follows: 80, fb_posts: 4, ig_posts: 5, ig_stories: 2, yt_uploads: 2, linkedin_posts: 2, seo_clicks: 20, seo_impressions: 200, wa_campaigns: 2, wa_targeted: 20, wa_delivered: 18, wa_read: 10 },
  ];

  it("aggregates Monthly master metrics without duplicate counting", () => {
    const totals = summariseMonthlyMaster(rows);
    expect(totals.months).toBe(2);
    expect(totals.paidSpendAed).toBe(480);
    expect(totals.fbFollows).toBe(119);
    expect(totals.igFollows).toBe(150);
    expect(totals.followerGrowth).toBe(269);
    expect(totalAedSpend(rows)).toBe(480);
    expect(totals.socialViews).toBe(3000);
  });

  it("calculates YouTube subscriber growth from workbook metric rows", () => {
    expect(
      youtubeSubscriberGrowth([
        { sheet_name: "YouTube content", metrics: { "Subscribers gained": 25, "Subscribers lost": 4 }, dimensions: {} },
        { sheet_name: "YouTube content", metrics: { "Subscribers gained": 5, "Subscribers lost": 1 }, dimensions: {} },
      ]),
    ).toBe(25);
  });

  it("keeps existing module and permission rules", () => {
    expect(can(["admin"], "admin.access")).toBe(true);
    expect(can(["analyst"], "admin.access")).toBe(false);
    expect(allowedModules(["social"], "analyst")).toEqual(["social"]);
    expect(allowedModules(["social"], "admin")).toContain("admin");
    expect(allowedModules(["social"], "superuser")).toContain("admin");
  });
});

describe("migration 0033 contents", () => {
  const sql = readFileSync(
    path.join(ROOT, "drizzle/migrations/0033_full_workbook_and_security_fixes.sql"),
    "utf8",
  );

  it("covers module RLS on all 18 protected tables", () => {
    for (const table of [
      "social_accounts","social_account_daily","social_posts",
      "competitors","competitor_monthly","competitor_activities",
      "web_pages","web_daily_metrics","seo_keywords","seo_keyword_history",
      "seo_search_daily","seo_workbook_metrics","seo_locations","seo_site_audits",
      "seo_audit_issues","seo_backlinks","seo_backlink_daily","seo_brand_terms",
    ]) {
      expect(sql).toContain(`'${table}'`);
    }
    expect(sql).toContain("has_module_access");
    expect(sql).toContain("user_has_module");
    expect(sql).toContain("has_active_auth_session");
  });

  it("fails closed for missing sessions and preserves canonical session functions", () => {
    expect(sql).toContain("if sid is null then\n    return false;");
    expect(sql).not.toMatch(/insufficient_privilege or undefined_table then\s+return true/);
    expect(sql).toContain("heartbeat_user_session(uuid)");
    expect(sql).toContain("deactivate_user_session(uuid)");
    expect(sql).toContain("drop function %s");
  });

  it("uses explicit hardcoded TRUNCATE statements and keeps the superuser guard", () => {
    expect(sql).toContain("current_is_superuser(auth.uid())");
    expect(sql).toContain("truncate table public.monthly_master_metrics restart identity cascade;");
    expect(sql).toContain("truncate table public.workbook_metric_rows restart identity cascade;");
    expect(sql).not.toContain("information_schema");
    expect(sql).not.toContain("execute 'truncate");
    expect(sql).toContain("revoke all on function public.reset_all_data_to_zero() from anon;");
  });

  it("hardens task approval and creates both workbook tables", () => {
    expect(sql).toContain("guard_task_self_update");
    expect(sql).toContain("You cannot approve your own task completion");
    expect(sql).toContain("create table if not exists public.monthly_master_metrics");
    expect(sql).toContain("create table if not exists public.workbook_metric_rows");
    expect(sql).toContain("fb_follows");
    expect(sql).toContain("ig_follows");
    expect(sql).toContain("wa_read");
  });
});

describe("connector config sanitizer", () => {
  it("trims non-empty string values and drops blanks", () => {
    expect(
      cleanConnectorConfig({
        accessToken: "  secret  ",
        empty: "   ",
        numberLike: 42 as unknown as string,
      } as never),
    ).toEqual({ accessToken: "secret" });
  });
});

describe("module, session, score and reset database guards", () => {
  const migration = readFileSync(
    path.join(ROOT, "drizzle", "migrations", "0033_full_workbook_and_security_fixes.sql"),
    "utf8",
  );

  it("defines module access using the existing permission logic and active sessions", () => {
    expect(migration).toContain("create or replace function public.has_module_access");
    expect(migration).toContain("public.user_has_module(_module)");
    expect(migration).toContain("public.has_active_auth_session()");
  });

  it("fails closed when the session id is missing", () => {
    expect(migration).toContain("if sid is null then");
    expect(migration).toContain("return false;");
  });

  it("protects lead scores from non-managers", () => {
    expect(migration).toContain("create or replace function public.guard_lead_score_write");
    expect(migration).toContain("Only administrators and managers can change a lead score");
  });

  it("uses explicit hardcoded reset statements", () => {
    expect(migration).toContain("truncate table public.workbook_metric_rows");
    expect(migration).toContain("truncate table public.monthly_master_metrics");
    expect(migration).not.toMatch(/information_schema/i);
  });

  it("drops only non-canonical session function signatures", () => {
    expect(migration).toContain("pg_get_function_identity_arguments(p.oid) <> 'uuid'");
    expect(migration).toContain("heartbeat_user_session(_session_token uuid)");
    expect(migration).toContain("deactivate_user_session(_session_token uuid)");
  });

  it("keeps module access for the social, competitor and web modules", () => {
    expect(allowedModules(["social"], "viewer")).toContain("social");
    expect(allowedModules(["competitors"], "viewer")).toContain("competitors");
    expect(allowedModules(["web"], "viewer")).toContain("web");
    expect(can(["viewer"], "admin.access")).toBe(false);
  });
});
