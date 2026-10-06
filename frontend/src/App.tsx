import { lazy, Suspense } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { LoadingState } from "./components/ui";
import { AuthProvider } from "./hooks/useAuth";
import { AppLayout, AuthLayout, RequireReviewer } from "./layouts/AppLayout";
import { ForgotPassword, Login, Register } from "./pages/Auth";

// Route-level code splitting (Phase 8): the sign-in pages are in the main bundle; every page
// behind login (and the chart library they use) is downloaded only when first visited.
const Dashboard = lazy(() => import("./pages/Dashboard").then((m) => ({ default: m.Dashboard })));
const Transactions = lazy(() => import("./pages/Transactions").then((m) => ({ default: m.Transactions })));
const Profile = lazy(() => import("./pages/Profile").then((m) => ({ default: m.Profile })));
const Budgets = lazy(() => import("./pages/Budgets").then((m) => ({ default: m.Budgets })));
const Analytics = lazy(() => import("./pages/Analytics").then((m) => ({ default: m.Analytics })));
const Predictions = lazy(() => import("./pages/Predictions").then((m) => ({ default: m.Predictions })));
const ReviewFeedback = lazy(() => import("./pages/ReviewFeedback").then((m) => ({ default: m.ReviewFeedback })));

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Suspense fallback={<LoadingState />}>
          <Routes>
            <Route element={<AuthLayout />}>
              <Route path="/login" element={<Login />} />
              <Route path="/register" element={<Register />} />
              <Route path="/forgot-password" element={<ForgotPassword />} />
            </Route>
            <Route element={<AppLayout />}>
              <Route path="/dashboard" element={<Dashboard />} />
              <Route path="/transactions" element={<Transactions />} />
              <Route path="/budgets" element={<Budgets />} />
              <Route path="/analytics" element={<Analytics />} />
              <Route path="/predictions" element={<Predictions />} />
              <Route path="/profile" element={<Profile />} />
              <Route element={<RequireReviewer />}>
                <Route path="/review/classification-feedback" element={<ReviewFeedback />} />
              </Route>
            </Route>
            <Route path="*" element={<Navigate to="/dashboard" replace />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </AuthProvider>
  );
}
