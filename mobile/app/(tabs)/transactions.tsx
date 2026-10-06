import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useMemo, useState } from "react";
import { Pressable, RefreshControl, SectionList, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { Banner, EmptyState, ErrorState, LoadingView } from "@/components/feedback/StateViews";
import { activeFilterCount, FilterSheet, NO_FILTERS, type Filters } from "@/components/transactions/FilterSheet";
import { TransactionRow } from "@/components/transactions/TransactionRow";
import { PrimaryButton, SecondaryButton } from "@/components/ui/Button";
import { Pagination } from "@/components/ui/Pagination";
import { TextInput } from "@/components/ui/TextInput";
import { colors, radius, sizes, spacing, typography } from "@/constants/theme";
import { useTransactions } from "@/hooks/useTransactions";
import type { Transaction } from "@/types/api";
import { groupByDay, paymentLabel } from "@/utils/format";

/** Search runs on the page being shown only: GET /api/transactions has no text-search parameter. */
function matches(t: Transaction, q: string, f: Filters) {
  if (f.payment === "none" ? t.payment_method !== null : f.payment && t.payment_method !== f.payment) return false;
  if (!q) return true;
  const hay = `${t.description} ${t.category} ${t.payment_method ? paymentLabel(t.payment_method) : ""}`.toLowerCase();
  return hay.includes(q);
}

export default function Transactions() {
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [sheet, setSheet] = useState(false);
  const [query, setQuery] = useState("");
  const { month, category, type } = filters;
  const server = useMemo(() => ({ month, category, type }), [month, category, type]);
  const list = useTransactions(server);

  const q = query.trim().toLowerCase();
  const local = !!q || filters.payment !== null; // narrowed on the device
  const shown = useMemo(() => list.items.filter((t) => matches(t, q, filters)), [list.items, q, filters]);
  const sections = useMemo(() => groupByDay(shown).map((g) => ({ title: g.day, data: g.items })), [shown]);
  const count = activeFilterCount(filters);
  const add = () => router.push("/transaction/new");

  const header = (
    <View style={styles.header}>
      <View style={styles.titleRow}>
        <Text style={styles.title} accessibilityRole="header">Transactions</Text>
        <Pressable onPress={add} accessibilityRole="button" accessibilityLabel="Add transaction" style={styles.addButton} testID="add">
          <Ionicons name="add" size={22} color={colors.onPrimary} />
          <Text style={styles.addText}>Add</Text>
        </Pressable>
      </View>
      <TextInput label="Search" value={query} onChangeText={setQuery} placeholder="Description, category or payment"
                 autoCapitalize="none" autoCorrect={false} returnKeyType="search" clearButtonMode="while-editing" />
      <View style={styles.actionsRow}>
        <Pressable onPress={() => setSheet(true)} accessibilityRole="button" testID="open-filters"
                   accessibilityLabel={count ? `Filters, ${count} active` : "Filters"} style={styles.filterButton}>
          <Ionicons name="options-outline" size={sizes.iconMd} color={colors.primary} />
          <Text style={styles.filterText}>Filters{count ? ` (${count})` : ""}</Text>
        </Pressable>
        <Pressable onPress={() => router.push("/import/transactions")} accessibilityRole="button" testID="import-transactions"
                   accessibilityLabel="Import transactions from CSV" style={styles.filterButton}>
          <Ionicons name="cloud-upload-outline" size={sizes.iconMd} color={colors.primary} />
          <Text style={styles.filterText}>Import CSV</Text>
        </Pressable>
      </View>
      {local && list.loaded && (
        <Text style={styles.caption} testID="local-note">
          Showing {shown.length} of the {list.items.length} transactions on this page. Use the page numbers to search other pages.
        </Text>
      )}
      {list.error && list.items.length > 0 && <Banner tone="error" message={`Couldn't refresh: ${list.error}`} />}
    </View>
  );

  let body: React.ReactElement | null = null;
  if (!list.loaded) body = <LoadingView message="Loading transactions..." />;
  else if (list.error && !list.items.length) body = <ErrorState message={list.error} onRetry={list.retry} />;
  else if (!shown.length) {
    body = count || q ? (
      <View style={styles.empty}>
        <EmptyState icon="search-outline" title="No matching transactions." message="Try a different search or filter." />
        <SecondaryButton title="Clear search and filters" onPress={() => { setQuery(""); setFilters(NO_FILTERS); }} />
      </View>
    ) : (
      <View style={styles.empty}>
        <EmptyState icon="receipt-outline" title="No transactions yet."
                    message="Add your first transaction to start tracking your finances." />
        <PrimaryButton title="Add Transaction" onPress={add} />
      </View>
    );
  }

  return (
    <SafeAreaView edges={["top"]} style={styles.safe}>
      <SectionList
        testID="transaction-list"
        sections={body ? [] : sections}
        keyExtractor={(t) => String(t.id)}
        renderSectionHeader={({ section }) => <Text style={styles.day}>{section.title}</Text>}
        renderItem={({ item }) => (
          <View style={styles.card}><TransactionRow t={item} showPayment onPress={() => router.push(`/transaction/${item.id}`)} /></View>
        )}
        ListHeaderComponent={header}
        ListEmptyComponent={body}
        ListFooterComponent={body ? null : <Pagination page={list.page} total={list.total} onChange={list.setPage} />}
        stickySectionHeadersEnabled={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={list.refreshing} onRefresh={list.refresh} colors={[colors.primary]} tintColor={colors.primary} />}
      />
      <FilterSheet open={sheet} value={filters} onClose={() => setSheet(false)}
                   onApply={(f) => { setFilters(f); setSheet(false); }} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg, gap: 0, width: "100%", maxWidth: sizes.maxContentWidth, alignSelf: "center", flexGrow: 1 },
  header: { gap: spacing.md, marginBottom: spacing.sm },
  titleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.sm },
  title: { ...typography.title, color: colors.text, flexShrink: 1 },
  addButton: {
    flexDirection: "row", alignItems: "center", gap: spacing.xs, minHeight: sizes.touchTarget, paddingHorizontal: spacing.lg,
    borderRadius: radius.pill, backgroundColor: colors.primary,
  },
  addText: { ...typography.label, color: colors.onPrimary, fontSize: 16 },
  actionsRow: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  filterButton: {
    flexDirection: "row", alignItems: "center", gap: spacing.sm, minHeight: sizes.touchTarget, alignSelf: "flex-start",
    paddingHorizontal: spacing.md, borderRadius: radius.md, borderWidth: 1.5, borderColor: colors.primary, backgroundColor: colors.surface,
  },
  filterText: { ...typography.label, color: colors.primary },
  caption: { ...typography.caption, color: colors.textMuted },
  day: { ...typography.caption, fontWeight: "600", color: colors.textMuted, textTransform: "uppercase", marginTop: spacing.lg, marginBottom: spacing.xs },
  card: { backgroundColor: colors.surface, paddingHorizontal: spacing.md, borderRadius: radius.md, marginBottom: spacing.xs, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  empty: { gap: spacing.md, paddingVertical: spacing.xl },
});
