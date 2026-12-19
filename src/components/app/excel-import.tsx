import { useServerFn } from "@tanstack/react-start";
import { CheckCircle2, FileSpreadsheet, TriangleAlert, Upload, X } from "lucide-react";
import { useRef, useState, type DragEvent } from "react";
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
  { key: "campaigns", label: "Campaigns (upserted)" },
  { key: "channel_daily_metrics", label: "Paid ad daily rows" },
  { key: "social_posts", label: "Social media posts" },
  { key: "web_daily_metrics", label: "GA4 web traffic rows" },
  { key: "leads", label: "CRM leads" },
];

const CATEGORY_ORDER = ["campaigns", "social", "web", "keywords", "leads"] as const;

export function ExcelImportPanel() {
  const importFn = useServerFn(importMarketingExcelData);
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);
  const [sheets, setSheets] = useState<RawSheet[] | null>(null);
  const [preflight, setPreflight] = useState<Preflight | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<ImportResult | null>(null);

  const reset = () => {
    setFileName(null);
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
      const res = await importFn({ data: { sheets: payload } });
      setProgress(100);
      setResult(res);
      const total = Object.values(res.counts).reduce((a, b) => a + b, 0);
      toast.success(`Import complete: ${total} rows written to the database.`);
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
                        ? "Written on import"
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
          {result.warnings.length > 0 && (
            <ul className="mt-3 space-y-1 text-xs text-muted-foreground">
              {result.warnings.map((w) => (
                <li key={w}>• {w}</li>
              ))}
            </ul>
          )}
        </div>
      )}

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
