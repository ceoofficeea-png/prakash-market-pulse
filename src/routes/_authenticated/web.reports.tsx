import { createFileRoute, Link } from "@tanstack/react-router";
import { Printer } from "lucide-react";

import { SeoSection } from "@/components/app/seo-nav";
import { SEO_SECTIONS } from "@/lib/seo-filters";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/_authenticated/web/reports")({
  head: () => ({ meta: [{ title: "SEO reports \u2014 Prakash Pump" }] }),
  component: ReportsPage,
});

function ReportsPage() {
  const sections = SEO_SECTIONS.filter((s) => s.to !== "/web/reports");

  return (
    <>
      <SeoSection
        title="Reports"
        description="Print any SEO screen to PDF through the browser. The report builder is a later stage."
        actions={
          <Button size="sm" onClick={() => window.print()}>
            <Printer /> Print this page
          </Button>
        }
      />

      <div className="panel divide-y divide-border">
        {sections.map((s) => (
          <Link
            key={s.to}
            to={s.to}
            className="flex items-center justify-between px-4 py-2.5 text-sm hover:bg-accent/50"
          >
            <span>{s.label}</span>
            <span className="text-xs text-muted-foreground">Open</span>
          </Link>
        ))}
      </div>

      <p className="mt-3 text-xs text-muted-foreground">
        A scheduled monthly report with brand and non-brand terms, top pages and a position summary
        is not built yet. Until then, open a section, set the filters and use print to save it as
        PDF.
      </p>
    </>
  );
}
