/** Design tokens. Screens and components use these; no raw colours or sizes elsewhere. */

export const colors = {
  primary: "#020617",       // the website's dark navy (slate-950): 19:1 on white
  primaryPressed: "#1E293B",
  primarySoft: "#E2E8F0",
  onPrimary: "#FFFFFF",

  background: "#F8FAFC",     // the website's page background
  surface: "#FFFFFF",
  border: "#E2E8F0",
  borderStrong: "#CBD5E1",

  text: "#020617",
  textMuted: "#586377",      // slate-toned grey, 6:1 on white
  textInverse: "#FFFFFF",

  income: "#15803D",
  incomeSoft: "#DCFCE7",
  expense: "#B91C1C",
  warning: "#B45309",
  warningSoft: "#FEF3C7",
  danger: "#B91C1C",
  dangerPressed: "#991B1B",
  dangerSoft: "#FEE2E2",
} as const;

export const spacing = { xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, xxxl: 48 } as const;

export const radius = { sm: 6, md: 10, lg: 14, xl: 20, pill: 999 } as const;

// Sizes in sp; the OS font-scale setting is respected (allowFontScaling stays on).
export const typography = {
  display: { fontSize: 28, lineHeight: 34, fontWeight: "700" },
  title: { fontSize: 22, lineHeight: 28, fontWeight: "700" },
  heading: { fontSize: 18, lineHeight: 24, fontWeight: "600" },
  body: { fontSize: 16, lineHeight: 22, fontWeight: "400" },
  label: { fontSize: 14, lineHeight: 20, fontWeight: "600" },
  caption: { fontSize: 13, lineHeight: 18, fontWeight: "400" },
} as const;

// boxShadow works on Android, iOS and web in RN 0.76+ (New Architecture).
export const shadow = {
  card: { boxShadow: "0 2px 8px rgba(17, 24, 39, 0.06)" },
} as const;

export const sizes = {
  touchTarget: 48,            // Android minimum touch target (dp)
  buttonHeight: 50,
  inputHeight: 50,
  iconMd: 22,
  iconLg: 40,
  maxContentWidth: 560,       // keeps content readable on large phones / tablets / landscape
} as const;
