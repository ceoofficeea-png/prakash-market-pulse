import { createFileRoute } from "@tanstack/react-router";

import { BarList, ChartCard, TrendChart } from "@/components/app/charts";
import { DataTable } from "@/components/app/data-table";
import { KpiCard } from "@/components/app/kpi-card";
import { KpiGrid } from "@/components/app/page";
import { SeoEmpty, SeoSection } from "@/components/app/seo-nav";
import { useLookups, useSeoSearch } from "@/lib/api";
import { fmtCompact, fmtPct } from "@/lib/format";
import { seoQueryFilters, useSeoFilters } from "@/lib/seo-filters";

export const Route = createFileRoute("/_authenticated/web/organic")({
  head: () => ({ meta: [{ title: "Organic search traffic \u2014 Prakash Pump" }] }),
  component: OrganicPage,
});

function OrganicPage() {
  const seo = useSeoFilters();
  const filters = seoQueryFilters(seo);
  const { country } = useLookups();
  const overall = useSeoSearch("all", filters);
  const trend = useSeoSearch("date", filters);
  const byCountry = useSeoSearch("country", filters);
  const byDevice = useSeoSearch("device", filters);

  const k = overall.data?.[0];
  const hasData = Boolean(k && (Number(k.impressions) > 0 || Number(k.clicks) > 0));

  return (
    <>
      <SeoSection
        title="Organic search traffic"
        description="Clicks and impressions from Search Console. The average position is weighted by impressions, so it is one true average for the window."
      />

      {hasData ? (
        <>
          <KpiGrid cols={5}>
            <KpiCard
              label="Clicks"
              value={fmtCompact(Number(k?.clicks ?? 0))}
              spark={(trend.data ?? []).map((r) => Number(r.clicks))}
            />
            <KpiCard
              label="Impressions"
              value={fmtCompact(Number(k?.impressions ?? 0))}
              color="var(--chart-2)"
              spark={(trend.data ?? []).map((r) => Number(r.impressions))}
            />
            <KpiCard label="CTR" value={fmtPct(k?.ctr ?? null, 2)} />
            <KpiCard
              label="Average position"
              value={k?.avg_position == null ? "Not available" : Number(k.avg_position).toFixed(1)}
              hint="impression-weighted"
            />
            <KpiCard label="Queries" value={fmtCompact(Number(k?.queries ?? 0))} />
          </KpiGrid>

          <div className="grid gap-4 xl:grid-cols-3">
            <ChartCard title="Clicks & impressions" className="xl:col-span-2">
              <TrendChart
                data={(trend.data ?? []).map((r) => ({
                  key: r.key,
                  clicks: Number(r.clicks),
                  impressions: Number(r.impressions),
                }))}
                series={[
                  { key: "clicks", label: "Clicks", color: "var(--chart-1)" },
                  {
                    key: "impressions",
                    label: "Impressions",
                    color: "var(--chart-2)",
                    axis: "right",
                  },
                ]}
                height={260}
              />
            </ChartCard>
            <ChartCard title="Clicks by device">
              <BarList
                items={[...(byDevice.data ?? [])]
                  .sort((a, b) => Number(b.clicks) - Number(a.clicks))
                  .map((r) => ({
                    id: r.key,
                    label: r.key,
                    value: Number(r.clicks),
                    sub: fmtPct(r.ctr ?? null, 2),
                  }))}
                color="var(--chart-3)"
              />
            </ChartCard>
          </div>

          <div className="mt-4">
            <DataTable
              rows={byCountry.data ?? []}
              rowKey={(r) => r.key}
              exportName="organic-by-country"
              pageSize={12}
              initialSort={{ key: "clicks", dir: "desc" }}
              columns={[
                {
                  key: "key",
                  header: "Country",
                  value: (r) => country(r.key)?.name ?? r.key,
                  cell: (r) => (
                    <>
                      {country(r.key)?.flag} {country(r.key)?.name ?? r.key}
                    </>
                  ),
                },
                {
                  key: "clicks",
                  header: "Clicks",
                  align: "right",
                  value: (r) => Number(r.clicks),
                  cell: (r) => fmtCompact(r.clicks),
                },
                {
                  key: "impressions",
                  header: "Impressions",
                  align: "right",
                  value: (r) => Number(r.impressions),
                  cell: (r) => fmtCompact(r.impressions),
                },
                {
                  key: "ctr",
                  header: "CTR",
                  align: "right",
                  value: (r) => r.ctr,
                  cell: (r) => fmtPct(r.ctr, 2),
                },
                {
                  key: "avg_position",
                  header: "Avg position",
                  align: "right",
                  value: (r) => r.avg_position,
                  cell: (r) =>
                    r.avg_position == null ? "Not available" : Number(r.avg_position).toFixed(1),
                },
                {
                  key: "queries",
                  header: "Queries",
                  align: "right",
                  value: (r) => Number(r.queries),
                  cell: (r) => fmtCompact(r.queries),
                },
              ]}
            />
          </div>
        </>
      ) : (
        <SeoEmpty
          title="No search data yet"
          detail="This section reads seo_search_daily, which an everyday Search Console sync fills. No row matches the current filter and date range, so there is nothing to show and nothing is estimated."
        />
      )}
    </>
  );
}
