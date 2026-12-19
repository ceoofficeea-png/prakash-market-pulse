import { createFileRoute } from "@tanstack/react-router";

import { KpiCard } from "@/components/app/kpi-card";
import { KpiGrid } from "@/components/app/page";
import { SeoEmpty, SeoSection } from "@/components/app/seo-nav";
import { useSeoAudit } from "@/lib/api";
import { fmtDateTime, fmtNum } from "@/lib/format";
import { seoSourceLabel } from "@/lib/seo-filters";

export const Route = createFileRoute("/_authenticated/web/audit")({
  head: () => ({ meta: [{ title: "Technical audit \u2014 Prakash Pump" }] }),
  component: AuditPage,
});

function AuditPage() {
  const audit = useSeoAudit();
  const a = audit.data;

  return (
    <>
      <SeoSection
        title="Technical audit"
        description="The newest finished crawl of prakashpump.com. The crawl runs in the app; nothing is bought from a vendor."
      />

      {!a ? (
        <SeoEmpty
          title="No crawl has finished yet"
          detail="A crawl writes one row to seo_site_audits and its issues to seo_audit_issues. No finished crawl exists, so there is no score to show."
        />
      ) : (
        <>
          <KpiGrid cols={5}>
            <KpiCard
              label="Health score"
              value={a.health_score == null ? "Not available" : Number(a.health_score).toFixed(0)}
              hint="of 100"
            />
            <KpiCard label="Pages crawled" value={fmtNum(a.pages_crawled)} />
            <KpiCard label="Errors" value={fmtNum(a.error_count)} color="var(--chart-5)" />
            <KpiCard label="Warnings" value={fmtNum(a.warning_count)} color="var(--chart-4)" />
            <KpiCard label="Notices" value={fmtNum(a.notice_count)} color="var(--chart-2)" />
          </KpiGrid>

          <div className="panel p-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <div className="eyebrow">Crawl id</div>
                <div className="num text-lg font-semibold">#{a.id}</div>
              </div>
              <div>
                <div className="eyebrow">Started</div>
                <div className="text-sm font-medium">{fmtDateTime(a.started_at)}</div>
              </div>
              <div>
                <div className="eyebrow">Finished</div>
                <div className="text-sm font-medium">{fmtDateTime(a.finished_at)}</div>
              </div>
              <div>
                <div className="eyebrow">Source</div>
                <div className="text-sm font-medium">{seoSourceLabel(a.data_source)}</div>
              </div>
            </div>
          </div>
        </>
      )}
    </>
  );
}
