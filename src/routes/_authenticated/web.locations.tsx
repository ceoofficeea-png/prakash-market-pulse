import { createFileRoute } from "@tanstack/react-router";
import { useMemo } from "react";

import { DataTable } from "@/components/app/data-table";
import { KpiCard } from "@/components/app/kpi-card";
import { KpiGrid } from "@/components/app/page";
import { SeoEmpty, SeoSection } from "@/components/app/seo-nav";
import { useLookups, useSeoRankings } from "@/lib/api";
import { fmtCompact } from "@/lib/format";
import { seoQueryFilters, useSeoFilters } from "@/lib/seo-filters";

export const Route = createFileRoute("/_authenticated/web/locations")({
  head: () => ({ meta: [{ title: "Rankings by location \u2014 Prakash Pump" }] }),
  component: LocationsPage,
});

interface PlaceRow {
  key: string;
  label: string;
  type: string;
  country: string;
  keywords: number;
  ranked: number;
  best: number | null;
  average: number | null;
  clicks: number;
  impressions: number;
}

function LocationsPage() {
  const seo = useSeoFilters();
  const { country } = useLookups();
  const rankings = useSeoRankings(seoQueryFilters(seo));

  // Rows are grouped by location_id, so country, state and city ranks stay in
  // separate groups and never share an average.
  const places = useMemo<PlaceRow[]>(() => {
    const rows = rankings.data ?? [];
    const map = new Map<string, { row: PlaceRow; sum: number }>();
    for (const r of rows) {
      const key =
        r.location_id != null ? `loc:${r.location_id}` : `country:${r.country_code ?? "unknown"}`;
      const label =
        r.city_name ??
        r.state_name ??
        country(r.country_code)?.name ??
        r.country_code ??
        "Not available";
      const current = map.get(key) ?? {
        row: {
          key,
          label,
          type: r.city_name ? "City" : r.state_name ? "Region" : "Country",
          country: r.country_code ?? "",
          keywords: 0,
          ranked: 0,
          best: null,
          average: null,
          clicks: 0,
          impressions: 0,
        },
        sum: 0,
      };
      current.row.keywords += 1;
      current.row.clicks += Number(r.clicks);
      current.row.impressions += Number(r.impressions);
      if (r.position != null) {
        const p = Number(r.position);
        current.row.ranked += 1;
        current.row.best = current.row.best == null ? p : Math.min(current.row.best, p);
        current.sum += p;
      }
      map.set(key, current);
    }
    return Array.from(map.values())
      .map(({ row, sum }) => ({ ...row, average: row.ranked ? sum / row.ranked : null }))
      .sort((a, b) => (a.best ?? 999) - (b.best ?? 999));
  }, [rankings.data, country]);

  const cityPlaces = places.filter((p) => p.type === "City").length;
  const rankedPlaces = places.filter((p) => p.best != null).length;

  return (
    <>
      <SeoSection
        title="Rankings by location"
        description="Each keyword belongs to exactly one country, state or city. A place with no stored snapshot shows no rank."
      />

      {places.length === 0 ? (
        <SeoEmpty
          title="No places with keyword snapshots"
          detail="A place appears here once a keyword snapshot points at it. Country rows come from the market list; state and city rows arrive with a CSV import or a ranking provider."
        />
      ) : (
        <>
          <KpiGrid cols={4}>
            <KpiCard
              label="Places tracked"
              value={String(places.length)}
              hint={`${rankedPlaces} with a rank`}
            />
            <KpiCard
              label="City-level places"
              value={String(cityPlaces)}
              hint="never mixed with country ranks"
            />
            <KpiCard
              label="Keywords tracked"
              value={String(places.reduce((a, p) => a + p.keywords, 0))}
            />
            <KpiCard
              label="Clicks in range"
              value={fmtCompact(places.reduce((a, p) => a + p.clicks, 0))}
              color="var(--chart-2)"
            />
          </KpiGrid>

          <DataTable
            rows={places}
            rowKey={(r) => r.key}
            searchKeys={[(r) => r.label, (r) => r.country]}
            searchPlaceholder="Search places…"
            exportName="seo-rankings-by-location"
            pageSize={15}
            initialSort={{ key: "best", dir: "asc" }}
            columns={[
              {
                key: "label",
                header: "Place",
                cell: (r) => <span className="font-medium">{r.label}</span>,
              },
              {
                key: "type",
                header: "Level",
                cell: (r) => <span className="text-xs text-muted-foreground">{r.type}</span>,
              },
              {
                key: "country",
                header: "Country",
                value: (r) => country(r.country)?.name ?? r.country,
                cell: (r) => (
                  <>
                    {country(r.country)?.flag} {country(r.country)?.name ?? r.country}
                  </>
                ),
              },
              { key: "keywords", header: "Keywords", align: "right", value: (r) => r.keywords },
              { key: "ranked", header: "Ranked", align: "right", value: (r) => r.ranked },
              {
                key: "best",
                header: "Best position",
                align: "right",
                value: (r) => r.best,
                cell: (r) => (r.best == null ? "Not available" : r.best.toFixed(1)),
              },
              {
                key: "average",
                header: "Avg position",
                align: "right",
                value: (r) => r.average,
                cell: (r) => (r.average == null ? "Not available" : r.average.toFixed(1)),
              },
              {
                key: "clicks",
                header: "Clicks",
                align: "right",
                value: (r) => r.clicks,
                cell: (r) => fmtCompact(r.clicks),
              },
              {
                key: "impressions",
                header: "Impressions",
                align: "right",
                value: (r) => r.impressions,
                cell: (r) => fmtCompact(r.impressions),
              },
            ]}
          />
        </>
      )}
    </>
  );
}
