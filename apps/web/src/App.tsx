import { Navigate, Route, Routes } from "react-router";
import { ErrorState, Loading } from "./components/States";
import { useSession } from "./lib/session";
import { ApprovalsPage } from "./pages/Approvals";
import { CustomerDetailPage } from "./pages/CustomerDetail";
import { CustomersPage } from "./pages/Customers";
import { Landing } from "./pages/Landing";
import { LicenseDetailPage } from "./pages/LicenseDetail";
import { NotFound } from "./pages/NotFound";
import { OrderDetailPage } from "./pages/OrderDetail";
import { OrdersPage } from "./pages/Orders";
import { RunDetailPage } from "./pages/RunDetail";
import { RunsPage } from "./pages/Runs";
import { Shell } from "./pages/Shell";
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

  return (
    <Routes>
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
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
