import {
  LayoutDashboard, ClipboardList, Bell, Settings, ListOrdered, History,
  Scissors, ChartNoAxesCombined, UsersRound, Wallet,
} from "lucide-react";
import { usesQueue } from "@/lib/platform";

export type DashboardSection =
  | "overview" | "orders" | "new" | "queue" | "history" | "services"
  | "notifications" | "payments" | "settings" | "analytics" | "customers" | "finance";

export function dashboardUrl(business: string, section: DashboardSection = "overview") {
  return "/owner/?" + new URLSearchParams({ business, view: section });
}

const sections = [
  { id: "overview", label: "Dashboard", icon: LayoutDashboard, capability: "dashboard" },
  { id: "orders", label: "Orders", icon: ClipboardList, capability: "orders" },
  { id: "queue", label: "Live Queue", icon: ListOrdered, capability: "queue" },
  { id: "history", label: "Token History", icon: History, capability: "queue" },
  { id: "services", label: "Services", icon: Scissors, capability: "manageQueue" },
  { id: "customers", label: "Customers", icon: UsersRound, capability: "manage" },
  { id: "analytics", label: "Analytics", icon: ChartNoAxesCombined, capability: "analytics" },
  { id: "finance", label: "Finance", icon: Wallet, capability: "manage" },
  { id: "notifications", label: "Notifications", icon: Bell, capability: "manage" },
  { id: "settings", label: "Settings", icon: Settings, capability: "manage" },
] as const;

export type DashboardNavigation = (typeof sections)[number];

export function dashboardModules({
  category, hasQueue, hasOrders, role, analyticsDays,
}: {
  category: string;
  hasQueue: boolean;
  hasOrders: boolean;
  role: "owner" | "operator" | "analyst";
  analyticsDays: number;
}) {
  const queueBusiness = usesQueue(category);
  const operate = role !== "analyst";
  const manage = role === "owner";
  const capabilities = {
    dashboard: true,
    orders: operate && (!queueBusiness || hasOrders),
    queue: operate && hasQueue,
    manageQueue: manage && hasQueue,
    analytics: role !== "operator" && analyticsDays > 0,
    manage,
  };
  return {
    capabilities,
    navigation: sections.filter(({ capability }) => capabilities[capability]),
    overview: !operate ? null : queueBusiness ? "queue" : "orders",
    createOrders: operate && !queueBusiness,
    paymentSettings: manage && capabilities.orders,
  } as const;
}
