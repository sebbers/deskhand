import { Navigate, Route, Routes } from "react-router";
import { ErrorState, Loading } from "./components/States";
import { ABOUT_PATH } from "./components/TourPlayer";
import { rememberStore, useSession } from "./lib/session";
import { ApprovalsPage } from "./pages/Approvals";
import { CustomerDetailPage } from "./pages/CustomerDetail";
import { CustomersPage } from "./pages/Customers";
import { ExperimentsPage } from "./pages/Experiments";
import { Landing } from "./pages/Landing";
import { LicenseDetailPage } from "./pages/LicenseDetail";
import { NotFound } from "./pages/NotFound";
import { OrderDetailPage } from "./pages/OrderDetail";
import { OrdersPage } from "./pages/Orders";
import { RunDetailPage } from "./pages/RunDetail";
import { RunsPage } from "./pages/Runs";
import { Shell } from "./pages/Shell";
import { StorefrontPage } from "./pages/Storefront";
import { SubscriptionsPage } from "./pages/Subscriptions";
import { SupportMessagePage, SupportPage } from "./pages/Support";

export function App() {
  const session = useSession();

  if (session.isPending)
    return (
      <main className="boot">
        <Loading label="Opening Deskhand…" />
      </main>
    );
  if (session.isError)
    return (
      <main className="boot">
        <ErrorState error={session.error} onRetry={() => void session.refetch()} />
      </main>
    );
  if (!session.data) return <Landing />;
  rememberStore();

  return (
    <Routes>
      {/* The landing page again, for a visitor who already has a store: the way back to what the
          first screen said, and to the tour. Outside the shell; it changes nothing in the store. */}
      <Route path={ABOUT_PATH} element={<Landing hasStore />} />
      <Route element={<Shell session={session.data} />}>
        {/* Support is where the product is: a visitor sees messages to answer, not a table of orders. */}
        <Route index element={<Navigate to="/support" replace />} />
        <Route path="orders" element={<OrdersPage />} />
        <Route path="orders/:number" element={<OrderDetailPage />} />
        <Route path="customers" element={<CustomersPage />} />
        <Route path="customers/:id" element={<CustomerDetailPage />} />
        <Route path="subscriptions" element={<SubscriptionsPage />} />
        <Route path="licenses/:idOrKey" element={<LicenseDetailPage />} />
        <Route path="support" element={<SupportPage />} />
        <Route path="support/:id" element={<SupportMessagePage />} />
        <Route path="approvals" element={<ApprovalsPage />} />
        <Route path="runs" element={<RunsPage />} />
        <Route path="runs/:runId" element={<RunDetailPage />} />
        <Route path="storefront" element={<StorefrontPage />} />
        <Route path="experiments" element={<ExperimentsPage />} />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
