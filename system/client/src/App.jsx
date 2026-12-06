import React, { useEffect } from "react";
import { Link, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { useAuth } from "./context/AuthContext.jsx";
import { useI18n } from "./context/LanguageContext.jsx";
import { AppLayout } from "./components/layout/AppLayout.jsx";
import Login from "./pages/Login.jsx";
import { ChangePassword, StaffForgotPassword, StaffResetPassword } from "./pages/StaffPassword.jsx";
import { ShopAccount, ShopCheckout, ShopOrders, ShopProduct, ShopReset, ShopVerify } from "./pages/shop/Shop.jsx";
import { ShopBookings, ShopGrooming, ShopGroomingBook, ShopHouses, ShopRelocation } from "./pages/shop/ShopServices.jsx";
import { SiteLayout } from "./site/SiteLayout.jsx";
import { SiteHome } from "./site/SiteHome.jsx";
import { SiteShop } from "./site/SiteShop.jsx";
import { SiteAbout } from "./site/SiteAbout.jsx";
import { SiteContact } from "./site/SiteContact.jsx";
import { SiteGrooming } from "./site/SiteGrooming.jsx";
import { SiteHouses } from "./site/SiteHouses.jsx";
import { SiteRelocation } from "./site/SiteRelocation.jsx";
import POS from "./pages/POS.jsx";
import Dashboard from "./pages/Dashboard.jsx";
import Products from "./pages/Products.jsx";
import Categories from "./pages/Categories.jsx";
import Users from "./pages/Users.jsx";
import Permissions from "./pages/Permissions.jsx";
import Branches from "./pages/Branches.jsx";
import Customers from "./pages/Customers.jsx";
import CustomerReceivables from "./pages/CustomerReceivables.jsx";
import CustomerAccountDetail from "./pages/CustomerAccountDetail.jsx";
import Returns from "./pages/Returns.jsx";
import Purchases from "./pages/Purchases.jsx";
import PurchaseOrders from "./pages/PurchaseOrders.jsx";
import PurchaseDetail from "./pages/PurchaseDetail.jsx";
import OnlineOrders from "./pages/OnlineOrders.jsx";
import PetTypes from "./pages/PetTypes.jsx";
import GroomingDesk from "./pages/GroomingDesk.jsx";
import RelocationDesk from "./pages/RelocationDesk.jsx";
import Promotions from "./pages/Promotions.jsx";
// fix-re: generated grooming coupons
import Coupons from "./pages/Coupons.jsx";
import Finance from "./pages/Finance.jsx";
import Vehicles from "./pages/Vehicles.jsx";
import Transfer, { TransferDetail, TransferHistory } from "./pages/Transfer.jsx";
import VehicleDashboard, { DamagedStockPage } from "./pages/VehicleDashboard.jsx";
import Count from "./pages/Count.jsx";
// fix-wo: stock write-offs
import StockWriteOffs from "./pages/StockWriteOffs.jsx";
import Cash from "./pages/Cash.jsx";
import Audit from "./pages/Audit.jsx";
import Alerts from "./pages/Alerts.jsx";
import Settings from "./pages/Settings.jsx";
import Devices from "./pages/Devices.jsx";
import SalesHistory from "./pages/SalesHistory.jsx";
import SaleDetail from "./pages/SaleDetail.jsx"; // fix-sh: one sale on its own page
import SalesOrders from "./pages/SalesOrders.jsx";
import B2B from "./pages/B2B.jsx";
// fix-rb: drivers / dispatch
import DriverDashboard from "./pages/DriverDashboard.jsx";
import Dispatch from "./pages/Dispatch.jsx";
import DriverApprovals from "./pages/DriverApprovals.jsx";
// fix-rd: payment confirmation queue, sales' van returns desk
import PaymentConfirmations from "./pages/PaymentConfirmations.jsx";
import VanReturnsDesk from "./pages/VanReturnsDesk.jsx";
// fix-rf: menu as one definition (landing per role), "Who sees what" guide
import { homePath, itemInMenu, menuItem, userContext } from "./lib/menuDefinition.js";
import MenuGuide from "./pages/MenuGuide.jsx";
// fix-gl: accounting core
import Accounting from "./pages/Accounting.jsx";
const loadReports = () => import("./pages/Reports.jsx");
const loadAppointments = () => import("./pages/Appointments.jsx");
// Business analytics (fix-rc).
const Analytics = React.lazy(() => import("./pages/Analytics.jsx"));

const Reports = React.lazy(loadReports);
const Appointments = React.lazy(loadAppointments);

function Protected({ children, roles, permission, anyPermission, anyModule, module }) {
  const { user, loading, can, canModule } = useAuth();
  const { t } = useI18n();
  const location = useLocation();
  if (loading) {
    return (
      <div style={{ padding: 24, textAlign: "center" }}>
        {t("common.loading")}
      </div>
    );
  }
  // fix-rf: keep the deep link; the login page returns there after signing in.
  if (!user) return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />;
  if (user.role !== "ADMIN") {
    // A screen this role may not use says so (a silent jump to the dashboard looked like a fault).
    const denied =
      (roles && !roles.includes(user.role)) ||
      (permission && !can(permission)) ||
      (Array.isArray(module) && !canModule(module[0], module[1])) ||
      (Array.isArray(anyPermission) && anyPermission.length > 0 && !anyPermission.some((key) => can(key))) ||
      // anyModule: [["returns", "view"], ...] — any one module right is enough.
      (Array.isArray(anyModule) && anyModule.length > 0 && !anyModule.some(([mod, action]) => canModule(mod, action)));
    if (denied) {
      return (
        <div className="card" role="alert" style={{ maxWidth: 520, margin: "24px auto", display: "grid", gap: 12 }}>
          <strong>{t("common.noAccessTitle")}</strong>
          <span>{t("common.noAccess")}</span>
          <Link to="/dashboard" className="btn-touch" style={{ background: "var(--accent)", color: "#fff", textDecoration: "none", textAlign: "center", maxWidth: 220 }}>
            {t("common.backToDashboard")}
          </Link>
        </div>
      );
    }
  }
  return children;
}

/**
 * fix-rb / fix-rf: a role whose menu leaves the Dashboard out (DRIVER) is sent to its home page
 * (ROLE_HOMES in lib/menuDefinition.js); everyone else sees the Dashboard here.
 */
function HomeDashboard() {
  const { user } = useAuth();
  const ctx = userContext(user);
  const home = homePath(ctx);
  if (!itemInMenu(menuItem("dashboard"), ctx) && home !== "/dashboard") return <Navigate to={home} replace />;
  return <Dashboard />;
}

export default function App() {
  const { user } = useAuth();

  useEffect(() => {
    if (!user) return undefined;
    const preload = () => {
      // Warm up heavy chunks in idle time for faster first navigation.
      Promise.allSettled([
        loadReports(),
        loadAppointments(),
      ]);
    };
    const schedule = window.requestIdleCallback || ((cb) => window.setTimeout(cb, 1200));
    const cancel = window.cancelIdleCallback || window.clearTimeout;
    const taskId = schedule(preload);
    return () => cancel(taskId);
  }, [user]);

  const lazyFallback = (
    <div style={{ padding: 24, textAlign: "center" }}>
      Loading...
    </div>
  );

  return (
    <React.Suspense fallback={lazyFallback}>
      <Routes>
        <Route element={<SiteLayout />}>
          <Route path="/" element={<SiteHome />} />
          <Route path="/about" element={<SiteAbout />} />
          <Route path="/pricing" element={<Navigate to="/shop" replace />} />
          <Route path="/privacy" element={<Navigate to="/" replace />} />
          <Route path="/contact" element={<SiteContact />} />
          <Route path="/shop" element={<SiteShop />} />
          <Route path="/grooming" element={<SiteGrooming />} />
          <Route path="/pet-houses" element={<SiteHouses />} />
          <Route path="/relocation" element={<SiteRelocation />} />
          <Route path="/shop/product/:id" element={<ShopProduct />} />
          <Route path="/shop/checkout" element={<ShopCheckout />} />
          <Route path="/shop/account" element={<ShopAccount />} />
          <Route path="/shop/verify" element={<ShopVerify />} />
          <Route path="/shop/reset" element={<ShopReset />} />
          <Route path="/shop/orders" element={<ShopOrders />} />
          <Route path="/shop/orders/:id" element={<ShopOrders />} />
          <Route path="/shop/grooming" element={<ShopGrooming />} />
          <Route path="/shop/grooming/bookings" element={<ShopBookings />} />
          <Route path="/shop/grooming/bookings/:id" element={<ShopBookings />} />
          <Route path="/shop/grooming/:packageId" element={<ShopGroomingBook />} />
          <Route path="/shop/houses" element={<ShopHouses />} />
          <Route path="/shop/relocation" element={<ShopRelocation />} />
          <Route path="/shop/relocation/:id" element={<ShopRelocation />} />
        </Route>
        <Route path="/login" element={<Login />} />
        <Route path="/forgot-password" element={<StaffForgotPassword />} />
        <Route path="/reset-password" element={<StaffResetPassword />} />
        <Route path="/register" element={<Navigate to="/login" replace />} />
        <Route
          element={
            <Protected>
              <AppLayout />
            </Protected>
          }
        >
          <Route path="/change-password" element={<ChangePassword />} />
          <Route path="/pos" element={<Protected permission="pos"><POS /></Protected>} />
          {/* fix-ra: B2B / Wholesale tab under POS (module b2b). */}
          <Route path="/pos/b2b" element={<Protected module={["b2b", "view"]}><B2B /></Protected>} />
          <Route path="/alerts" element={<Alerts />} />
          <Route path="/dashboard" element={<HomeDashboard />} />
          {/* fix-rb: drivers / dispatch */}
          <Route path="/driver" element={<Protected module={["driver", "view"]}><DriverDashboard /></Protected>} />
          <Route path="/dispatch" element={<Protected module={["dispatch", "view"]}><Dispatch /></Protected>} />
          <Route path="/driver-approvals" element={<Protected module={["driverApprovals", "view"]}><DriverApprovals /></Protected>} />
          {/* fix-rd: payment confirmation, van returns desk */}
          <Route path="/payment-confirmations" element={<Protected module={["paymentConfirm", "view"]}><PaymentConfirmations /></Protected>} />
          <Route path="/van-returns" element={<Protected module={["returns", "view"]}><VanReturnsDesk /></Protected>} />
          {/* fix-gl: accounting (chart, journals, approvals, periods, opening balances, checks) */}
          {["/accounting", "/accounting/:tab", "/accounting/journals/:id", "/accounting/journals/:id/edit"].map((path) => (
            <Route key={path} path={path} element={<Protected module={["accounting", "view"]}><Accounting /></Protected>} />
          ))}
          <Route
            path="/sales"
            element={
              <Protected anyPermission={["pos", "reports"]}>
                <SalesHistory />
              </Protected>
            }
          />
          {/* fix-sh: sale page (details, edit, delete, due payment) */}
          <Route
            path="/sales/:id"
            element={
              <Protected anyPermission={["pos", "reports"]}>
                <SaleDetail />
              </Protected>
            }
          />
          <Route
            path="/sales-orders"
            element={
              <Protected module={["salesOrders", "view"]}>
                <SalesOrders />
              </Protected>
            }
          />
          <Route path="/settings" element={<Settings />} />
          {/* fix-hw: printer / drawer / scanner test and till setup (admin + supervisor / manager) */}
          <Route
            path="/settings/devices"
            element={
              <Protected roles={["ADMIN", "SUPERVISOR", "MANAGER"]}>
                <Devices />
              </Protected>
            }
          />
          <Route path="/print-settings" element={<Navigate to="/settings" replace />} />
          <Route
            path="/reports"
            element={
              <Protected permission="reports">
                <Reports />
              </Protected>
            }
          />
          <Route
            path="/analytics"
            element={
              <Protected module={["finance", "view"]}>
                <Analytics />
              </Protected>
            }
          />
          <Route
            path="/appointments"
            element={
              <Protected module={["grooming", "view"]}>
                <Appointments />
              </Protected>
            }
          />
          <Route
            path="/products"
            element={
              <Protected permission="productsView">
                <Products />
              </Protected>
            }
          />
          <Route
            path="/categories"
            element={
              <Protected permission="catalogEdit">
                <Categories />
              </Protected>
            }
          />
          <Route
            path="/customers"
            element={
              <Protected permission="customers">
                <Customers />
              </Protected>
            }
          />
          <Route
            path="/customer-accounts"
            element={
              <Protected permission="receivables">
                <CustomerReceivables />
              </Protected>
            }
          />
          <Route
            path="/customer-accounts/:customerId"
            element={
              <Protected permission="receivables">
                <CustomerAccountDetail />
              </Protected>
            }
          />
          <Route
            path="/users"
            element={
              <Protected roles={["ADMIN"]}>
                <Users />
              </Protected>
            }
          />
          <Route
            path="/permissions"
            element={
              <Protected roles={["ADMIN"]}>
                <Permissions />
              </Protected>
            }
          />
          {/* fix-rf: who sees what (roles × screens), generated from the menu and the role maps */}
          <Route path="/permissions/guide" element={<Protected roles={["ADMIN"]}><MenuGuide /></Protected>} />
          <Route
            path="/branches"
            element={
              <Protected roles={["ADMIN"]}>
                <Branches />
              </Protected>
            }
          />
          <Route
            path="/returns"
            element={
              <Protected permission="refunds">
                <Returns />
              </Protected>
            }
          />
          <Route
            path="/purchase-orders"
            element={
              <Protected permission="purchases">
                <PurchaseOrders />
              </Protected>
            }
          />
          <Route
            path="/online-orders"
            element={
              <Protected module={["orders", "view"]}>
                <OnlineOrders />
              </Protected>
            }
          />
          <Route
            path="/promotions"
            element={
              <Protected module={["promotions", "view"]}>
                <Promotions />
              </Protected>
            }
          />
          {/* fix-re: generated grooming coupons (batches, codes, printable sheet) */}
          {["/promotions/coupons", "/promotions/coupons/:id", "/promotions/coupons/:id/:view"].map((path) => (
            <Route key={path} path={path} element={<Protected module={["promotions", "view"]}><Coupons /></Protected>} />
          ))}
          <Route
            path="/finance"
            element={
              <Protected module={["finance", "view"]}>
                <Finance />
              </Protected>
            }
          />
          <Route
            path="/vehicles"
            element={
              <Protected anyModule={[["delivery", "create"], ["returns", "view"]]}>
                <Vehicles />
              </Protected>
            }
          />
          <Route
            path="/vehicles/:id"
            element={
              <Protected anyModule={[["returns", "view"]]}>
                <VehicleDashboard />
              </Protected>
            }
          />
          <Route
            path="/damaged-stock"
            element={
              <Protected anyModule={[["returns", "view"]]}>
                <DamagedStockPage />
              </Protected>
            }
          />
          {/* Staff desks live under /admin so the public /grooming and /relocation pages never shadow them. */}
          <Route
            path="/admin/grooming"
            element={
              <Protected module={["grooming", "view"]}>
                <GroomingDesk />
              </Protected>
            }
          />
          <Route
            path="/admin/relocation"
            element={
              <Protected module={["relocation", "view"]}>
                <RelocationDesk />
              </Protected>
            }
          />
          <Route
            path="/pet-types"
            element={
              <Protected module={["products", "edit"]}>
                <PetTypes />
              </Protected>
            }
          />
          <Route
            path="/purchases"
            element={
              <Protected permission="purchases">
                <Purchases />
              </Protected>
            }
          />
          <Route
            path="/purchases/:id"
            element={
              <Protected permission="purchases">
                <PurchaseDetail />
              </Protected>
            }
          />
          <Route
            path="/transfer"
            element={
              <Protected permission="transfer">
                <Transfer />
              </Protected>
            }
          />
          <Route
            path="/transfer/history"
            element={
              <Protected anyModule={[["warehouses", "view"]]}>
                <TransferHistory />
              </Protected>
            }
          />
          <Route
            path="/transfer/history/:id"
            element={
              <Protected anyModule={[["warehouses", "view"]]}>
                <TransferDetail />
              </Protected>
            }
          />
          <Route
            path="/count"
            element={
              <Protected permission="stockCount">
                <Count />
              </Protected>
            }
          />
          {/* fix-wo: stock write-offs (list + dialog) */}
          <Route path="/stock-writeoffs" element={<Protected module={["stockWriteOff", "view"]}><StockWriteOffs /></Protected>} />
          <Route
            path="/cash"
            element={
              <Protected permission="cashSession">
                <Cash />
              </Protected>
            }
          />
          <Route
            path="/audit"
            element={
              <Protected permission="audit">
                <Audit />
              </Protected>
            }
          />
        </Route>
        <Route
          path="*"
          element={<Navigate to={user ? homePath(userContext(user)) : "/"} replace />}
        />
      </Routes>
    </React.Suspense>
  );
}
