import { Link, useRouterState } from "@tanstack/react-router";
import { RotateCcw, Search } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useSeoLocations } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import {
  placeOptions,
  SEO_DEVICES,
  SEO_ENGINES,
  SEO_LANGUAGES,
  SEO_SECTIONS,
  SEO_SOURCES,
  seoSectionPath,
  useSeoFilters,
} from "@/lib/seo-filters";
import { cn } from "@/lib/utils";

/** Section links for the eight SEO screens; one sidebar item opens all of them. */
export function SeoNav() {
  const path = useRouterState({ select: (r) => r.location.pathname });
  return (
    <nav
      aria-label="Website and SEO sections"
      className="mb-3 flex flex-wrap gap-1 rounded-lg border border-border bg-card/60 p-1"
    >
      {SEO_SECTIONS.map((section) => {
        // Same rule the filter bar uses to stay on a section.
        const active = seoSectionPath(path) === section.to;
        return (
          <Link
            key={section.to}
            to={section.to}
            aria-current={active ? "page" : undefined}
            className={cn(
              "rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
              active
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            {section.label}
          </Link>
        );
      })}
    </nav>
  );
}

const ALL = "__all";

function SeoPick({
  label,
  allLabel,
  value,
  options,
  onChange,
  emptyLabel,
}: {
  label: string;
  allLabel: string;
  value: string;
  options: { id: string; label: string }[];
  onChange: (value: string | undefined) => void;
  emptyLabel?: string | undefined;
}) {
  return (
    <Select
      value={value || ALL}
      onValueChange={(next) => onChange(next === ALL ? undefined : next)}
      {...(options.length === 0 ? { disabled: true } : {})}
    >
      <SelectTrigger
        aria-label={label}
        className="h-8 w-auto min-w-32 gap-1.5 border-border bg-surface text-xs"
      >
        <span className="shrink-0 text-muted-foreground">{label}</span>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>{allLabel}</SelectItem>
        {options.length === 0 ? (
          <SelectItem value="__none" disabled>
            {emptyLabel ?? "Nothing saved yet"}
          </SelectItem>
        ) : (
          options.map((option) => (
            <SelectItem key={option.id} value={option.id}>
              {option.label}
            </SelectItem>
          ))
        )}
      </SelectContent>
    </Select>
  );
}

/** Engine, device, language, place, source and keyword filters, kept in the URL. */
export function SeoFilterBar() {
  const seo = useSeoFilters();
  const countries = useFilters().countries;
  const locations = useSeoLocations();
  const [q, setQ] = useState(seo.q);

  useEffect(() => setQ(seo.q), [seo.q]);

  const { states, cities } = placeOptions(locations.data ?? [], countries, seo.state);

  const commitKeyword = () => {
    const next = q.trim();
    if (next !== seo.q) seo.set({ q: next || undefined });
  };

  return (
    <div className="mb-4 rounded-lg border border-border bg-card/60 p-2">
      <div className="flex flex-wrap items-center gap-2">
        <SeoPick
          label="Engine"
          allLabel="All engines"
          value={seo.engine}
          options={SEO_ENGINES}
          onChange={(v) => seo.set({ engine: v })}
        />
        <SeoPick
          label="Device"
          allLabel="All devices"
          value={seo.device}
          options={SEO_DEVICES}
          onChange={(v) => seo.set({ device: v })}
        />
        <SeoPick
          label="Language"
          allLabel="All languages"
          value={seo.language}
          options={SEO_LANGUAGES}
          onChange={(v) => seo.set({ language: v })}
        />
        <SeoPick
          label="Region"
          allLabel="All regions"
          value={seo.state}
          emptyLabel="No regions imported yet"
          options={states.map((s) => ({ id: s, label: s }))}
          onChange={(v) => seo.set({ state: v, city: undefined })}
        />
        <SeoPick
          label="City"
          allLabel="All cities"
          value={seo.city}
          emptyLabel="No cities imported yet"
          options={cities.map((c) => ({ id: c, label: c }))}
          onChange={(v) => seo.set({ city: v })}
        />
        <SeoPick
          label="Source"
          allLabel="All sources"
          value={seo.source}
          options={SEO_SOURCES}
          onChange={(v) => seo.set({ source: v })}
        />
        <form
          className="relative"
          onSubmit={(e) => {
            e.preventDefault();
            commitKeyword();
          }}
        >
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onBlur={commitKeyword}
            placeholder="Keyword contains…"
            aria-label="Keyword contains"
            className="h-8 w-52 pl-8 text-xs"
          />
        </form>
        {seo.active && (
          <Button
            variant="ghost"
            size="sm"
            className="h-8 text-muted-foreground"
            onClick={seo.reset}
          >
            <RotateCcw /> Reset
          </Button>
        )}
      </div>
      {seo.locationNote && <p className="mt-2 text-xs text-warning">{seo.locationNote}</p>}
    </div>
  );
}

/** Small heading for a section inside the SEO module. */
export function SeoSection({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string | undefined;
  actions?: ReactNode | undefined;
}) {
  return (
    <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
      <div>
        <h2 className="text-lg font-semibold text-foreground">{title}</h2>
        {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** Honest empty state for a section whose data has not been imported yet. */
export function SeoEmpty({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="panel p-8 text-center">
      <p className="text-sm font-medium text-foreground">{title}</p>
      <p className="mx-auto mt-1 max-w-xl text-xs text-muted-foreground">{detail}</p>
    </div>
  );
}
