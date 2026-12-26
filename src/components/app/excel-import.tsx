import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { CheckCircle2, FileSpreadsheet, TriangleAlert, Upload, X } from "lucide-react";
import { useRef, useState, useEffect, type DragEvent } from "react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { supabase } from "@/integrations/supabase/client";
import { importMarketingExcelData } from "@/lib/excel-import.functions";
import {
  categoryLabel,
  inspectSheets,
  readWorkbookSheets,
  type ImportCounts,
  type ImportResult,
  type Preflight,
  type RawSheet,
} from "@/lib/excel-import";

const ACCEPT = ".xlsx,.xls,.csv";

const TABLE_ROWS: { key: keyof ImportCounts; label: string }[] = [
  { key: "workbook_rows", label: "Workbook rows stored (all sheets)" },
  { key: "campaigns", label: "Campaigns (upserted)" },
  { key: "channel_daily_metrics", label: "Paid ad rows mapped" },
  { key: "social_posts", label: "Social media posts mapped" },
  { key: "web_daily_metrics", label: "GA4 web traffic rows mapped" },
  { key: "web_pages", label: "GA4 landing pages mapped" },
  { key: "leads", label: "CRM leads mapped" },
  { key: "seo_keywords", label: "SEO keywords mapped" },
  { key: "seo_metrics", label: "SEO pages, countries, devices & filters mapped" },
  { key: "expenses", label: "Expense lines mapped" },
  { key: "expense_monthly", label: "Monthly paid-media rows mapped" },
  { key: "insights", label: "AI insights generated" },
  { key: "competitors", label: "LinkedIn competitors mapped" },
  { key: "business_profiles", label: "Business profiles mapped" },
];

const CATEGORY_ORDER = [
  "campaigns",
  "social",
  "web",
  "keywords",
  "leads",
  "summary",
  "competitors",
] as const;

type StoredWorkbookSheet = { sheet: string; category: string; rows: number; provider: string };
type StoredWorkbookImport = {
  id: number;
  file_name: string;
  imported_at: string;
  row_count: number;
  sheet_count: number;
  summary: { sheets?: StoredWorkbookSheet[] } | null;
};

function WorkbookDataPanel() {
  const stored = useQuery({
    queryKey: ["workbook-imports"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("workbook_imports")
        .select("id, file_name, imported_at, row_count, sheet_count, summary")
        .order("imported_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return data as unknown as StoredWorkbookImport | null;
    },
  });
  const latest = stored.data;
  if (!latest) return null;
  const sheets = latest.summary?.sheets ?? [];
  return (
    <div className="panel p-4">
      <h3 className="text-sm font-semibold text-foreground">Stored workbook data in portal</h3>
      <p className="mt-1 text-xs text-muted-foreground">
        Latest import: {latest.file_name} · {latest.row_count} rows across {latest.sheet_count}{" "}
        sheets
      </p>
      <div className="mt-3 max-h-72 overflow-auto rounded-md border border-border/60">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-border text-left text-muted-foreground">
              <th className="px-3 py-2">Sheet</th>
              <th className="px-3 py-2">API / provider</th>
              <th className="px-3 py-2">Area</th>
              <th className="px-3 py-2 text-right">Rows</th>
            </tr>
          </thead>
          <tbody>
            {sheets.map((s) => (
              <tr key={s.sheet} className="border-b border-border/60 last:border-0">
                <td className="px-3 py-1.5 text-foreground">{s.sheet}</td>
                <td className="px-3 py-1.5 text-muted-foreground">{s.provider}</td>
                <td className="px-3 py-1.5 text-muted-foreground">{s.category}</td>
                <td className="num px-3 py-1.5 text-right">{s.rows}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ExcelImportPanel() {
  const importFn = useServerFn(importMarketingExcelData);
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileChecksum, setFileChecksum] = useState<string | null>(null);
  const [fileSize, setFileSize] = useState<number | null>(null);
  const [sheets, setSheets] = useState<RawSheet[] | null>(null);
  const [preflight, setPreflight] = useState<Preflight | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<ImportResult | null>(null);

  const reset = () => {
    setFileName(null);
    setFileChecksum(null);
    setFileSize(null);
    setSheets(null);
    setPreflight(null);
    setResult(null);
    setProgress(0);
    if (inputRef.current) inputRef.current.value = "";
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) {
      toast.error("Choose an Excel workbook (.xlsx, .xls) or a .csv file.");
      return;
    }
    setParsing(true);
    setResult(null);
    setProgress(0);
    try {
      const buffer = await file.arrayBuffer();
      setFileSize(file.size);
      // SHA-256 of the actual file bytes (computed in the browser).
      const hashBuffer = await crypto.subtle.digest("SHA-256", buffer);
      const hashHex = Array.from(new Uint8Array(hashBuffer))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      setFileChecksum(hashHex);
      const parsed = await readWorkbookSheets(buffer);
      setFileName(file.name);
      setSheets(parsed);
      setPreflight(inspectSheets(parsed));
    } catch (err) {
      reset();
      toast.error(err instanceof Error ? err.message : "Could not read that file.");
    } finally {
      setParsing(false);
    }
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    void handleFile(e.dataTransfer.files?.[0]);
  };

  const runImport = async () => {
    if (!sheets) return;
    setConfirmOpen(false);
    setBusy(true);
    setProgress(15);
    try {
      // Round-trip once so Date cells travel as ISO strings.
      const payload = JSON.parse(JSON.stringify(sheets)) as RawSheet[];
      setProgress(40);
      const res = await importFn({
        data: {
          sheets: payload,
          fileName: fileName ?? undefined,
          fileChecksum: fileChecksum ?? undefined,
          fileSize: fileSize ?? undefined,
        },
      });
      setProgress(100);
      setResult(res);
      void qc.invalidateQueries({ queryKey: ["workbook-imports"] });
      if (res.alreadyImported) {
        const info = res.duplicateInfo;
        toast.info(
          `This workbook has already been imported successfully. No duplicate records were created. Previous import: ${info?.importedAt ?? ""}`,
        );
      } else {
        const total = Object.values(res.counts).reduce((a, b) => a + b, 0);
        toast.success(`Import complete: ${total} rows written to the database.`);
      }
    } catch (err) {
      setProgress(0);
      toast.error(err instanceof Error ? err.message : "The import failed.");
    } finally {
      setBusy(false);
    }
  };

  const started = Boolean(sheets && preflight);
  const ready = preflight?.ready === true;

  return (
    <div className="space-y-4">
      <div className="panel p-4">
        <h3 className="text-sm font-semibold text-foreground">Upload marketing workbook</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          Drop the master spreadsheet to check its sheets before anything is written. The file is
          read in this browser and only the mapped rows are sent to the database.
        </p>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={`mt-3 flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center transition-colors ${
            dragging ? "border-primary bg-primary/5" : "border-border bg-surface/60"
          }`}
        >
          <Upload className="size-6 text-muted-foreground" />
          <p className="text-sm text-foreground">Drag and drop an .xlsx, .xls or .csv file here</p>
          <p className="text-xs text-muted-foreground">or</p>
          <input
            ref={inputRef}
            id="excel-import-file"
            type="file"
            accept={ACCEPT}
            className="sr-only"
            onChange={(e) => void handleFile(e.target.files?.[0])}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={parsing || busy}
            onClick={() => inputRef.current?.click()}
          >
            <FileSpreadsheet /> {parsing ? "Reading file…" : "Choose file"}
          </Button>
        </div>

        {fileName && (
          <div className="mt-3 flex items-center justify-between gap-2 text-xs">
            <span className="truncate text-foreground">{fileName}</span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 text-muted-foreground"
              disabled={busy}
              onClick={reset}
            >
              <X /> Clear
            </Button>
          </div>
        )}
      </div>

      {started && preflight && (
        <div className="panel p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-foreground">Sheet inspector</h3>
            {ready ? (
              <Badge variant="success" className="gap-1">
                <CheckCircle2 className="size-3" /> Ready for Ingestion
              </Badge>
            ) : (
              <Badge variant="warning" className="gap-1">
                <TriangleAlert className="size-3" /> Needs attention
              </Badge>
            )}
          </div>

          <div className="mt-3 space-y-2">
            {CATEGORY_ORDER.map((id) => {
              const lines = preflight.lines.filter((l) => l.category === id);
              if (lines.length === 0) {
                return (
                  <div
                    key={id}
                    className="flex items-center justify-between rounded-md border border-border/60 px-3 py-2 text-xs"
                  >
                    <span className="text-muted-foreground">{categoryLabel(id)}</span>
                    <span className="text-muted-foreground">Not found in this file</span>
                  </div>
                );
              }
              const total = lines.reduce((a, l) => a + l.total, 0);
              const readyRows = lines.reduce((a, l) => a + l.ready, 0);
              const imported = lines[0]?.imported === true;
              return (
                <div
                  key={id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 px-3 py-2 text-xs"
                >
                  <div>
                    <div className="font-medium text-foreground">{categoryLabel(id)}</div>
                    <div className="text-muted-foreground">
                      {lines.map((l) => `"${l.sheet}"`).join(", ")}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="num text-foreground">
                      {total} rows detected · {readyRows} ready
                    </div>
                    <div className="text-muted-foreground">
                      {imported
                        ? "Stored in workbook rows and mapped to portal tables"
                        : "Detected only — not written by this import"}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {preflight.lines.some((l) => l.category === "unknown") && (
            <div className="mt-3 space-y-1">
              {preflight.lines
                .filter((l) => l.category === "unknown")
                .map((l) => (
                  <p key={l.sheet} className="text-xs text-muted-foreground">
                    Unrecognised sheet: <span className="text-foreground">{l.sheet}</span> (
                    {l.total} rows) — it will be skipped.
                  </p>
                ))}
            </div>
          )}

          {preflight.warnings.length > 0 && (
            <ul className="mt-3 space-y-1 rounded-md border border-warning/30 bg-warning/10 p-3 text-xs text-warning">
              {preflight.warnings.map((w) => (
                <li key={w} className="flex items-start gap-1.5">
                  <TriangleAlert className="mt-0.5 size-3 shrink-0" /> {w}
                </li>
              ))}
            </ul>
          )}

          {busy && (
            <div className="mt-4 space-y-1.5">
              <Progress value={progress} />
              <p className="text-xs text-muted-foreground">
                {progress < 40
                  ? "Validating rows…"
                  : progress < 100
                    ? "Writing to the database…"
                    : "Finishing…"}
              </p>
            </div>
          )}

          <div className="mt-4 flex justify-end">
            <Button type="button" disabled={!ready || busy} onClick={() => setConfirmOpen(true)}>
              <Upload /> {busy ? "Importing…" : "Import Data to Live Database"}
            </Button>
          </div>
        </div>
      )}

      {result && result.alreadyImported && result.duplicateInfo && (
        <div className="panel p-4 border border-info/40 bg-info/5">
          <h3 className="text-sm font-semibold text-foreground">Duplicate workbook detected</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            This workbook has already been imported successfully. No duplicate records were created.
          </p>
          <div className="mt-2 grid gap-1 text-xs sm:grid-cols-2">
            <div>Workbook name: <span className="font-medium">{result.duplicateInfo.fileName}</span></div>
            <div>Previous import date: <span className="font-medium">{result.duplicateInfo.importedAt}</span></div>
            <div>Previous import status: <span className="font-medium">{result.duplicateInfo.status}</span></div>
            <div>Previous record count: <span className="font-medium">{result.duplicateInfo.rowCount}</span></div>
            <div>New records inserted: <span className="font-medium">0</span></div>
            <div>Records updated: <span className="font-medium">0</span></div>
            <div>Records unchanged: <span className="font-medium">{result.duplicateInfo.unchanged}</span></div>
            <div>Duplicate records prevented: <span className="font-medium">{result.duplicateInfo.duplicatesPrevented}</span></div>
          </div>
        </div>
      )}
      {result && (
        <div className="panel p-4">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="size-4 text-success" />
            <h3 className="text-sm font-semibold text-foreground">Import summary</h3>
          </div>
          <table className="mt-3 w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted-foreground">
                <th className="py-1.5">Table</th>
                <th className="py-1.5 text-right">Inserted / updated</th>
                <th className="py-1.5 text-right">Skipped</th>
              </tr>
            </thead>
            <tbody>
              {TABLE_ROWS.map((row) => (
                <tr key={row.key} className="border-b border-border/60 last:border-0">
                  <td className="py-1.5">{row.label}</td>
                  <td className="num py-1.5 text-right">{result.counts[row.key]}</td>
                  <td className="num py-1.5 text-right text-muted-foreground">
                    {result.skipped[row.key]}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {result.summary && result.summary.length > 0 && (
            <div className="mt-4 overflow-auto rounded-md border border-border/60">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border text-left text-muted-foreground">
                    <th className="px-3 py-2">Sheet Name</th>
                    <th className="px-3 py-2 text-right">Imported</th>
                    <th className="px-3 py-2 text-right">Updated</th>
                    <th className="px-3 py-2 text-right">Skipped</th>
                    <th className="px-3 py-2">Exact Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {result.summary.map((row) => (
                    <tr key={row.sheet} className="border-b border-border/60 last:border-0">
                      <td className="px-3 py-1.5 text-foreground">{row.sheet}</td>
                      <td className="num px-3 py-1.5 text-right">{row.imported}</td>
                      <td className="num px-3 py-1.5 text-right">{row.updated}</td>
                      <td className="num px-3 py-1.5 text-right text-muted-foreground">
                        {row.skipped}
                      </td>
                      <td className="px-3 py-1.5 text-muted-foreground">{row.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {result.totals && (
            <div className="mt-3 grid gap-1 rounded-md border border-border/60 p-3 text-xs sm:grid-cols-2 lg:grid-cols-3">
              <div>Total records imported: <span className="num font-medium">{result.totals.imported}</span></div>
              <div>Total records updated: <span className="num font-medium">{result.totals.updated}</span></div>
              <div>Total records skipped: <span className="num font-medium">{result.totals.skipped}</span></div>
              <div>Facebook followers imported: <span className="num font-medium">{result.totals.facebookFollowers}</span></div>
              <div>Instagram followers imported: <span className="num font-medium">{result.totals.instagramFollowers}</span></div>
              <div>Total follower growth: <span className="num font-medium">{result.totals.totalFollowerGrowth}</span></div>
              <div>AED spend ingested: <span className="num font-medium">{result.totals.aedSpendIngested.toLocaleString("en-AE")}</span></div>
            </div>
          )}
          {result.warnings.length > 0 && (
            <ul className="mt-3 space-y-1 text-xs text-muted-foreground">
              {result.warnings.map((w) => (
                <li key={w}>• {w}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <WorkbookDataPanel />

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Import this workbook into the live database?</AlertDialogTitle>
            <AlertDialogDescription>
              {preflight?.readyCount ?? 0} rows will be written now. Campaigns are matched on their
              code and updated; daily metrics, posts, web traffic and leads are added as new rows.
              Check the sheet inspector before you continue.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void runImport();
              }}
            >
              Import Data
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export type StoredWorkbookRow = {
  id: number;
  sheet_name: string;
  provider: string;
  dataset: string;
  row_index: number;
  row_data: Record<string, unknown>;
  created_at: string;
};

export function WorkbookRowsViewer() {
  const [selectedSheet, setSelectedSheet] = useState<string>("");
  const [page, setPage] = useState(0);
  const PAGE_SIZE = 25;

  const latestImport = useQuery({
    queryKey: ["workbook-imports", "latest-id"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("workbook_imports")
        .select("id")
        .order("imported_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return (data?.id as number | undefined) ?? null;
    },
  });

  const sheetNames = useQuery({
    queryKey: ["workbook-import-sheets", latestImport.data],
    enabled: latestImport.data != null,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("workbook_import_rows")
        .select("sheet_name")
        .eq("import_id", latestImport.data as number);
      if (error) throw error;
      const names = Array.from(new Set((data ?? []).map((r) => r.sheet_name))).sort();
      return names;
    },
  });

  // Default selected sheet once names load.
  useEffect(() => {
    if (!selectedSheet && (sheetNames.data ?? []).length > 0) {
      setSelectedSheet(sheetNames.data![0]!);
    }
  }, [sheetNames.data, selectedSheet]);

  const rows = useQuery({
    queryKey: ["workbook-rows", latestImport.data, selectedSheet, page],
    enabled: latestImport.data != null && !!selectedSheet,
    queryFn: async () => {
      const from = page * PAGE_SIZE;
      const to = from + PAGE_SIZE - 1;
      const { data, error, count } = await supabase
        .from("workbook_import_rows")
        .select("id, sheet_name, provider, dataset, row_index, row_data, created_at", {
          count: "exact",
        })
        .eq("import_id", latestImport.data as number)
        .eq("sheet_name", selectedSheet)
        .order("row_index")
        .range(from, to);
      if (error) throw error;
      return { rows: (data ?? []) as StoredWorkbookRow[], count: count ?? 0 };
    },
  });



  if (latestImport.isLoading) return null;
  if (!latestImport.data) {
    return (
      <div className="panel p-4 text-xs text-muted-foreground">
        No workbook has been imported yet. Upload one in the Data Import tab to browse its rows.
      </div>
    );
  }

  return (
    <div className="panel p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-foreground">Browse stored workbook rows</h3>
        <div className="flex items-center gap-2">
          <select
            className="h-8 rounded-md border border-border bg-background px-2 text-xs"
            value={selectedSheet}
            onChange={(e) => {
              setSelectedSheet(e.target.value);
              setPage(0);
            }}
          >
            {(sheetNames.data ?? []).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </div>
      </div>
      {rows.isLoading ? (
        <p className="mt-3 text-xs text-muted-foreground">Loading rows…</p>
      ) : (
        <>
          <div className="mt-3 max-h-96 overflow-auto rounded-md border border-border/60">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border text-left text-muted-foreground">
                  <th className="px-3 py-2 whitespace-nowrap">Row</th>
                  <th className="px-3 py-2">Data</th>
                </tr>
              </thead>
              <tbody>
                {(rows.data?.rows ?? []).map((r) => (
                  <tr key={r.id} className="border-b border-border/60 last:border-0 align-top">
                    <td className="px-3 py-1.5 text-foreground whitespace-nowrap num">{r.row_index + 1}</td>
                    <td className="px-3 py-1.5 text-foreground">
                      <code className="block max-w-[60ch] whitespace-pre-wrap break-all text-[11px] text-muted-foreground">
                        {JSON.stringify(r.row_data ?? {})}
                      </code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
            <span>
              {rows.data?.count ?? 0} rows · page {page + 1} of{" "}
              {Math.max(1, Math.ceil((rows.data?.count ?? 0) / PAGE_SIZE))}
            </span>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={page === 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
              >
                Prev
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={(page + 1) * PAGE_SIZE >= (rows.data?.count ?? 0)}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
