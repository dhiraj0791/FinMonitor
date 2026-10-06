import { Ionicons } from "@expo/vector-icons";
import * as DocumentPicker from "expo-document-picker";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { Banner, ErrorState, LoadingView } from "@/components/feedback/StateViews";
import { ScreenContainer } from "@/components/layout/ScreenContainer";
import { PrimaryButton, SecondaryButton } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { colors, radius, spacing, typography } from "@/constants/theme";
import { markFinanceChanged } from "@/hooks/financeVersion";
import { userMessage } from "@/services/api";
import { importApi, type PickedFile } from "@/services/finance";
import type { BudgetInput, ImportFormat, ImportKind, ImportPreview, TransactionInput } from "@/types/api";
import { leaveTo } from "@/utils/navigation";
import { discardPickedFile } from "@/utils/tempFile";

const NOUN: Record<ImportKind, string> = { transactions: "transactions", budgets: "budgets" };
const MAX_FILES = 10; // per import: keeps one upload within the server's rate limits
// The picker filter only narrows the list; the server decides what is a valid CSV.
const PICK_TYPES = ["text/csv", "text/comma-separated-values", "application/csv", "application/vnd.ms-excel", "text/plain", "application/octet-stream"];

type Row = TransactionInput | BudgetInput;
/** One selected file and what the server said about it. */
interface Item {
  id: number;
  file: PickedFile;
  status: "checking" | "ready" | "blocked" | "error" | "imported";
  preview?: ImportPreview<Row>;
  message?: string;
}

const size = (b: number | null) => (b === null ? "" : b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const plural = (n: number, noun: string) => `${n.toLocaleString()} ${n === 1 ? noun.replace(/s$/, "") : noun}`;

function Stat({ label, value, bad }: { label: string; value: number; bad?: boolean }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.caption}>{label}</Text>
      <Text style={[styles.statValue, bad && { color: colors.danger }]}>{value.toLocaleString()}</Text>
    </View>
  );
}

/** Why a file will not be imported: invalid rows, already imported, or empty. */
function Problems({ p }: { p: ImportPreview<Row> }) {
  return (
    <>
      <View style={styles.stats}>
        <Stat label="Rows" value={p.total_rows} />
        <Stat label="Valid" value={p.valid_rows} />
        <Stat label="Invalid" value={p.invalid_rows} bad={p.invalid_rows > 0} />
      </View>
      {p.already_imported && (
        <Banner tone="error" message={`This exact file was already imported on ${new Date(p.already_imported.imported_at).toLocaleDateString()} (${p.already_imported.row_count} rows). It will be skipped.`} />
      )}
      {p.total_rows === 0 && <Banner tone="error" message="The file has no data rows." />}
      {p.invalid_rows > 0 && (
        <>
          <Text style={styles.heading} testID="import-failed">This file will be skipped</Text>
          <Text style={styles.body}>
            {p.invalid_rows === 1 ? "1 row contains" : `${p.invalid_rows.toLocaleString()} rows contain`} errors. A file is only imported when every row is valid: fix the CSV and add it again.
          </Text>
          {p.errors.map((e, i) => (
            <View key={i} style={styles.errorRow} testID="import-error">
              <Text style={styles.errorWhere}>Row {e.row}{e.field && e.field !== "row" ? ` · ${e.field}` : ""}</Text>
              <Text style={styles.body}>{e.message}</Text>
            </View>
          ))}
          {p.errors_truncated && <Text style={styles.caption}>Only the first {p.errors.length} problems are listed.</Text>}
        </>
      )}
    </>
  );
}

export default function ImportCsv() {
  const { kind: raw } = useLocalSearchParams<{ kind: string }>();
  const kind: ImportKind | null = raw === "transactions" || raw === "budgets" ? raw : null;
  const noun = kind ? NOUN[kind] : "";
  const [format, setFormat] = useState<ImportFormat | null>(null);
  const [formatError, setFormatError] = useState<string | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importedRows, setImportedRows] = useState(0);
  const [toRemove, setToRemove] = useState<Item | null>(null); // file awaiting delete confirmation
  const itemsRef = useRef<Item[]>([]);
  itemsRef.current = items;
  const nextId = useRef(0);
  const confirming = useRef(false); // synchronous: one import run per tap burst

  const loadFormat = useCallback(async () => {
    if (!kind) return;
    setFormatError(null);
    try { setFormat(await importApi.format(kind)); } catch (e) { setFormatError(userMessage(e)); }
  }, [kind]);
  useEffect(() => { void loadFormat(); }, [loadFormat]);
  // Leaving the screen discards the cached copies of every picked file.
  useEffect(() => () => itemsRef.current.forEach((i) => discardPickedFile(i.file.uri)), []);

  const update = (id: number, patch: Partial<Item>) => setItems((cur) => cur.map((it) => (it.id === id ? { ...it, ...patch } : it)));

  const check = async (it: Item) => {
    if (!kind) return;
    try {
      const preview = await importApi.preview<Row>(kind, it.file); // the server parses + validates every row; nothing saved
      update(it.id, { status: preview.can_import ? "ready" : "blocked", preview });
    } catch (e) {
      update(it.id, { status: "error", message: userMessage(e) }); // e.g. bad header, not UTF-8, too many rows
    }
  };

  // Each pick ADDS to the list, so files can be chosen in several steps.
  const pick = async () => {
    const res = await DocumentPicker.getDocumentAsync({ type: PICK_TYPES, copyToCacheDirectory: true, multiple: true });
    if (res.canceled || !res.assets?.length) return;
    const have = itemsRef.current;
    const same = (a: PickedFile, b: PickedFile) => a.name === b.name && a.size === b.size;
    const fresh: PickedFile[] = res.assets
      .map((a) => ({ name: a.name, size: a.size ?? null, uri: a.uri, file: Platform.OS === "web" ? a.file : undefined }) as PickedFile)
      .filter((f, i, all) => !have.some((h) => same(h.file, f)) && all.findIndex((x) => same(x, f)) === i);
    const room = Math.max(0, MAX_FILES - have.length);
    const taken = fresh.slice(0, room);
    fresh.slice(room).forEach((f) => discardPickedFile(f.uri));
    setNotice(fresh.length > room
      ? `You can import at most ${MAX_FILES} files at a time. ${taken.length ? `Only the first ${taken.length} of the files you chose ${taken.length === 1 ? "was" : "were"} added.` : "No more files were added."} Remove a file or import these first.`
      : null);

    const added: Item[] = taken.map((file) => {
      const tooBig = format && file.size !== null && file.size > format.max_file_bytes;
      const notCsv = !file.name.toLowerCase().endsWith(".csv");
      return {
        id: nextId.current++, file,
        status: tooBig || notCsv ? "error" : "checking",
        message: notCsv ? "Choose a .csv file." : tooBig ? `This file is ${size(file.size)}; the maximum is ${size(format!.max_file_bytes)}.` : undefined,
      } as Item;
    });
    setItems((cur) => [...cur, ...added]);
    for (const it of added) if (it.status === "checking") await check(it);
  };

  const removeFile = () => {
    if (!toRemove) return;
    discardPickedFile(toRemove.file.uri);
    setItems((cur) => cur.filter((i) => i.id !== toRemove.id));
    setToRemove(null);
  };

  const ready = items.filter((i) => i.status === "ready");
  const readyRows = ready.reduce((n, i) => n + (i.preview?.total_rows ?? 0), 0);
  const checking = items.some((i) => i.status === "checking");

  const runImport = async () => {
    if (!kind || confirming.current || !ready.length) return;
    confirming.current = true;
    setImporting(true);
    setNotice(null);
    let rows = importedRows;
    let allDone = true;
    for (const it of itemsRef.current) {
      if (it.status !== "ready" || !it.preview) { allDone &&= it.status === "imported"; continue; }
      try {
        // Same file + the preview's sha256: the server re-validates and saves every row or none.
        const result = await importApi.confirm(kind, it.file, it.preview.file_sha256);
        rows += result.imported;
        update(it.id, { status: "imported", message: `${plural(result.imported, noun)} imported` });
        discardPickedFile(it.file.uri);
      } catch (e) {
        allDone = false;
        update(it.id, { status: "error", message: userMessage(e) }); // nothing of this file was saved (atomic)
      }
    }
    markFinanceChanged(); // Home, Transactions and Budgets refetch on their next focus
    setImportedRows(rows);
    setImporting(false);
    confirming.current = false;
    if (!allDone) setNotice("Some files were not imported. See the list above.");
  };

  if (!kind) return <ScreenContainer edges={["bottom"]}><ErrorState message="Unknown import type." /></ScreenContainer>;
  const title = kind === "transactions" ? "Import transactions" : "Import budgets";
  const view = kind === "transactions" ? "/transactions" : "/budgets";
  const finished = importedRows > 0 && !items.some((i) => i.status === "ready" || i.status === "checking");

  return (
    <ScreenContainer edges={["bottom"]}>
      <Stack.Screen options={{ title }} />

      {items.length === 0 && (
        <Card>
          <Text style={styles.heading}>CSV format</Text>
          {formatError ? <ErrorState message={formatError} onRetry={loadFormat} />
            : !format ? <LoadingView />
            : (
              <>
                <Text style={styles.body}>
                  UTF-8 CSV · up to {size(format.max_file_bytes)} and {format.max_rows.toLocaleString()} rows per file · one header row with these columns:
                </Text>
                {format.columns.map((c) => (
                  <Text key={c.name} style={styles.caption}>
                    <Text style={styles.mono}>{c.name}</Text>{c.required ? "" : " (optional)"}: {c.description}
                  </Text>
                ))}
                <Text style={styles.caption}>Example:</Text>
                <Text style={[styles.mono, styles.example]} selectable>{format.template_csv.trim()}</Text>
              </>
            )}
        </Card>
      )}

      {items.map((it) => (
        <Card key={it.id} testID={`import-file-${it.file.name}`}>
          <View style={styles.fileHead}>
            <Text style={[styles.filename, styles.flex]} testID="import-filename">{it.file.name}{it.file.size !== null ? ` · ${size(it.file.size)}` : ""}</Text>
            {it.status !== "imported" && (
              <Pressable onPress={() => setToRemove(it)} disabled={importing} hitSlop={8} accessibilityRole="button"
                accessibilityLabel={`Remove ${it.file.name}`} style={styles.trash} testID={`remove-${it.file.name}`}>
                <Ionicons name="trash-outline" size={22} color={colors.textMuted} />
              </Pressable>
            )}
          </View>
          {it.status === "checking" && <LoadingView message="Checking every row..." />}
          {it.status === "error" && <Banner tone="error" message={it.message ?? "Could not check this file."} />}
          {it.status === "imported" && <Text style={styles.ok} testID="import-done">✓ {it.message}</Text>}
          {it.status === "ready" && it.preview && <Text style={styles.ok} testID="import-ready">✓ {plural(it.preview.total_rows, "rows")}, all valid</Text>}
          {it.status === "blocked" && it.preview && <Problems p={it.preview} />}
        </Card>
      ))}

      {!!notice && <Banner tone="error" message={notice} />}

      {finished && (
        <Card testID="import-summary">
          <Text style={styles.heading} accessibilityRole="header">Import complete</Text>
          <Text style={styles.body}>{plural(importedRows, noun)} imported.</Text>
          <PrimaryButton title={kind === "transactions" ? "View Transactions" : "View Budgets"} onPress={() => router.navigate(view)} />
        </Card>
      )}

      {!finished && (
        <PrimaryButton
          title={ready.length ? `Import ${plural(ready.length, "files")} (${readyRows.toLocaleString()} ${noun})` : `Import ${noun}`}
          onPress={runImport} loading={importing} disabled={!ready.length || checking} testID="confirm-import" />
      )}
      <SecondaryButton title={items.length ? "Add more CSV files" : "Choose CSV files"} onPress={pick} testID="pick-file"
                       disabled={!format || importing || items.length >= MAX_FILES} />
      <SecondaryButton title={importedRows > 0 ? "Done" : "Cancel"} disabled={importing}
                       onPress={() => { itemsRef.current.forEach((i) => discardPickedFile(i.file.uri)); leaveTo(view); }} />

      <ConfirmDialog open={toRemove !== null} title="Remove this file?" confirmLabel="Remove"
        message={toRemove ? `${toRemove.file.name} will be removed from the list and will not be imported.` : ""}
        onConfirm={removeFile} onCancel={() => setToRemove(null)} />
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  heading: { ...typography.heading, color: colors.text },
  body: { ...typography.body, color: colors.text },
  caption: { ...typography.caption, color: colors.textMuted },
  ok: { ...typography.body, color: colors.income },
  mono: { fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" }), color: colors.text },
  example: { ...typography.caption, backgroundColor: colors.background, padding: spacing.sm, borderRadius: radius.sm },
  fileHead: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  filename: { ...typography.body, fontWeight: "600", color: colors.text },
  trash: { width: 40, height: 40, alignItems: "center", justifyContent: "center" },
  stats: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  stat: { flexGrow: 1, flexBasis: 80, padding: spacing.sm, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, alignItems: "center" },
  statValue: { ...typography.heading, color: colors.text, fontVariant: ["tabular-nums"] },
  errorRow: { gap: 2, paddingVertical: spacing.xs, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  errorWhere: { ...typography.label, color: colors.danger },
});
