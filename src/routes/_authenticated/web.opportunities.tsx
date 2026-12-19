import { createFileRoute } from "@tanstack/react-router";

import { DataTable } from "@/components/app/data-table";
import { KpiCard } from "@/components/app/kpi-card";
import { KpiGrid } from "@/components/app/page";
import { SeoEmpty, SeoSection } from "@/components/app/seo-nav";
import { useLookups, useSeoRankings } from "@/lib/api";
import { fmtCompact } from "@/lib/format";
import { seoQueryFilters, useSeoFilters } from "@/lib/seo-filters";

export const Route = createFileRoute("/_authenticated/web/opportunities")({
  head: () => ({ meta: [{ title: "SEO opportunities \u2014 Prakash Pump" }] }),
  component: OpportunitiesPage,
});

/** Positions 4 to 20 are close enough to reach the top without new content. */
const FIRST_PAGE_END = 10;
const LAST_PAGE_TWO = 20;

function OpportunitiesPage() {
  const seo = useSeoFilters();
  const { country } = useLookups();
  const rankings = useSeoRankings(seoQueryFilters(seo));
  const rows = (rankings.data ?? []).filter(
    (r) => r.position != null && Number(r.position) >= 4 && Number(r.position) <= LAST_PAGE_TWO,
  );
  const sorted = [...rows].sort(
    (a, b) => Number(b.search_volume ?? 0) - Number(a.search_volume ?? 0),
  );
  const pageTwo = rows.filter((r) => Number(r.position) > FIRST_PAGE_END).length;
  const volume = rows.reduce((sum, r) => sum + Number(r.search_volume ?? 0), 0);
  const missing = (rankings.data ?? []).filter((r) => r.position == null).length;

  return (
    <>
      <SeoSection
        title="Opportunities"
        description="Keywords that already rank between positions 4 and 20. They need an improvement, not a new page."
      />

      {rows.length === 0 ? (
        <SeoEmpty
          title="No keyword sits between positions 4 and 20"
          detail="This list is built from the stored positions only. Change the date range, place or engine filter, or import a newer keyword check."
        />
      ) : (
        <>
          <KpiGrid cols={4}>
            <KpiCard label="In reach" value={String(rows.length)} hint="positions 4–20" />
            <KpiCard label="On page 2" value={String(pageTwo)} hint="positions 11–20" />
            <KpiCard
              label="Search volume"
              value={fmtCompact(volume)}
              hint="sum of these keywords"
              color="var(--chart-2)"
            />
            <KpiCard
              label="Without a position"
              value={String(missing)}
              hint="cannot be scored yet"
            />
          </KpiGrid>

          <DataTable
            rows={sorted}
            rowKey={(r) => `${r.keyword_id}-${r.search_engine}-${r.device}-${r.location_id ?? 0}`}
            searchKeys={[(r) => r.keyword]}
            searchPlaceholder="Search keywords…"
            exportName="seo-opportunities"
            pageSize={15}
            initialSort={{ key: "search_volume", dir: "desc" }}
            columns={[
              {
                key: "keyword",
                header: "Keyword",
                value: (r) => r.keyword,
                cell: (r) => <span className="font-medium">{r.keyword}</span>,
              },
              {
                key: "place",
                header: "Place",
                value: (r) =>
                  [r.city_name, r.state_name, country(r.country_code)?.name ?? r.country_code]
                    .filter(Boolean)
                    .join(", "),
              },
              {
                key: "position",
                header: "Position",
                align: "right",
                value: (r) => Number(r.position),
                cell: (r) => Number(r.position).toFixed(1),
              },
              {
                key: "gap",
                header: "Gap to top 3",
                align: "right",
                value: (r) => Number(r.position) - 3,
                cell: (r) => <span className="num">{(Number(r.position) - 3).toFixed(1)}</span>,
              },
              {
                key: "page",
                header: "Page",
                value: (r) => (Number(r.position) <= FIRST_PAGE_END ? "Page 1" : "Page 2"),
                cell: (r) => (
                  <span className="text-xs text-muted-foreground">
                    {Number(r.position) <= FIRST_PAGE_END ? "Page 1" : "Page 2"}
                  </span>
                ),
              },
              {
                key: "search_volume",
                header: "Volume",
                align: "right",
                value: (r) => r.search_volume,
                cell: (r) => fmtCompact(r.search_volume),
              },
              { key: "difficulty", header: "KD", align: "right", value: (r) => r.difficulty },
              {
                key: "cpc",
                header: "CPC",
                align: "right",
                value: (r) => r.cpc,
                cell: (r) => (r.cpc == null ? "—" : `$${Number(r.cpc).toFixed(2)}`),
              },
            ]}
          />
        </>
      )}
    </>
  );
}
