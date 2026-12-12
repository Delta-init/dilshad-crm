"use client";
import React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { DeltaMark } from "@/components/brand/DeltaMark";
import {
  LayoutDashboard,
  LayoutGrid,
  Users,
  Shield,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  FileText,
  UsersRound,
  BookOpen,
  BarChart2,
  TrendingUp,
  X,
  Bell,
  Settings,
  GraduationCap,
  PhoneCall,
  Headphones,
  Receipt,
  CalendarCheck,
  CalendarDays,
  TimerOff,
  Activity,
  DoorOpen,
  CalendarClock,
  Coins,
  Trophy,
  Wallet,
  WalletCards,
  HandCoins,
  Repeat2, MessageCircle, Megaphone, Send,
  Gem, ExternalLink,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useMayMoveToCrm } from "@/hooks/useCrmLeadMoves";
import { useUiStore } from "@/lib/store/uiStore";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  TooltipProvider,
} from "@/components/ui/tooltip";
import {
  Drawer,
  DrawerContent,
} from "@/components/ui/drawer";
import { useAuthStore } from "@/lib/store/authStore";
import { useUserLeadStats } from "@/hooks/useLeads";
import { useMyReminderCount } from "@/hooks/useReminders";
import { useBalanceDueCount } from "@/hooks/useBalancePayments";
import { useRepeatLeadCount } from "@/hooks/useRepeatLeads";
import { useWhatsAppUnread } from "@/hooks/useWhatsApp";
import { useQueryClient } from "@tanstack/react-query";
import { getSocket } from "@/lib/socket";

export const navItems: { href: string; label: string; icon: React.ElementType; permModule: string | null }[] = [
  { href: "/dashboard", label: "Dashboard",          icon: LayoutDashboard, permModule: "dashboard" },
  // My Tracker hidden for everyone (the user, 2026-11-01); its page sends anyone who opens it to the dashboard.
  // { href: "/my-tracker",label: "My Tracker",         icon: ClipboardCheck,  permModule: "tracker"   },
  { href: "/leads",     label: "Leads",              icon: FileText,        permModule: "leads"     },
  // Team leaders, Super Admins and the Sales Manager only (hidden for everyone else below) — 2026-10-23
  { href: "/repeat-leads", label: "Repeat leads",    icon: Repeat2,         permModule: "leads"     },
  // Leads moved to another CRM, with Undo (2026-11-19) — Super Admins, the Sales Manager, team leaders (hidden below).
  { href: "/moved-leads", label: "Moved leads",      icon: Send,            permModule: "leads"     },
  { href: "/calls",     label: "Calls",              icon: PhoneCall,       permModule: "calls"     },
  /* Calls marked for training, to listen and learn (2026-11-03); open to every role until unticked. */
  { href: "/training-calls", label: "Training calls", icon: Headphones, permModule: "trainingCalls" },
  { href: "/whatsapp",  label: "WhatsApp",           icon: MessageCircle,   permModule: "whatsapp"  },
  /* WhatsApp campaigns (2026-11-29): one offer from one person's WhatsApp to a team's open leads, slowly — a Super Admin only (hidden below). */
  { href: "/campaigns", label: "Campaigns",          icon: Megaphone,       permModule: null        },
  { href: "/reminders", label: "Reminders",          icon: Bell,            permModule: "reminders" },
  /* The Super Admin's, unless a role is given the Inactive Leads box. */
  { href: "/inactive-leads", label: "Inactive Leads", icon: TimerOff,       permModule: "inactive-leads" },
  { href: "/activity",  label: "Activity",           icon: Activity,        permModule: "activity"  },
  { href: "/teams",     label: "Teams",              icon: UsersRound,      permModule: "teams"     },
  { href: "/courses",   label: "Courses",            icon: BookOpen,        permModule: "courses"   },
  { href: "/reports",   label: "Reports",            icon: BarChart2,       permModule: "reports"   },
  { href: "/users",     label: "Users",              icon: Users,           permModule: "users"     },
  { href: "/closings", label: "Daily Closings",     icon: CalendarCheck,   permModule: "closings"  },
  { href: "/enrolments",label: "My Enrolments",      icon: Receipt,         permModule: "enrolments" },
  /* Part-paid closes and their next payments, for finance to approve (2026-10-13); the number is what is overdue or due in 3 days. */
  { href: "/balance-payments", label: "Balance payments", icon: HandCoins, permModule: "balancePayments" },
  /* Commission, Leaderboard, Mentors and Calendar were open to everyone and are
     still open to every role until its box is unticked on the Roles screen
     (2026-10-07). Commission: the server narrows each person to their own,
     their team's or everyone's, and only a Super Admin changes the plan. */
  { href: "/commission",label: "Commission",         icon: Coins,           permModule: "commission" },
  { href: "/leaderboard",label: "Leaderboard",       icon: Trophy,          permModule: "leaderboard" },
  /* Open to every role by default; the server narrows it to their own month
     (everyone's for a Super Admin and the Sales Manager). */
  { href: "/my-pay",    label: "My Pay",             icon: Wallet,          permModule: "pay"       },
  /* My Wallet, from the HRMS (2026-11-04): salary a day at a time, deductions and why, commission, what finance paid — everyone's own. */
  { href: "/wallet",    label: "My Wallet",          icon: WalletCards,     permModule: null },
  { href: "/mentors",   label: "Mentors",            icon: CalendarDays,    permModule: "mentors"   },
  /* The office's meeting rooms, booked through the HRMS (2026-10-19) — open to everyone signed in. */
  { href: "/meeting-rooms", label: "Meeting rooms", icon: DoorOpen, permModule: null },
  { href: "/calendar",  label: "Calendar",           icon: CalendarClock,   permModule: "calendar"  },
  { href: "/students",  label: "Students",           icon: GraduationCap,   permModule: "students"  },
  { href: "/roles",     label: "Roles & Permissions",icon: Shield,          permModule: "roles"     },
  { href: "/settings",  label: "Settings",           icon: Settings,        permModule: null        },
];

/**
 * DGO Points (2026-11-21): staff rewards live in HRMS, so this is one link out
 * of the CRM, opened in a new tab — HRMS asks for its own sign-in if needed.
 * Kept out of `navItems` on purpose: the header, command palette and the
 * permission redirect read that list as pages of this app.
 */
export const HRMS_DGO_POINTS_URL = `${(process.env.NEXT_PUBLIC_HRMS_URL || "https://hrms.deltainstitutions.com").replace(/\/+$/, "")}/dgo-points`;

function DgoPointsLink({ collapsed = false, onNavigate }: { collapsed?: boolean; onNavigate?: () => void }) {
  const link = (
    <a
      href={HRMS_DGO_POINTS_URL}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => onNavigate?.()}
      className="relative flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors duration-150 text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground"
    >
      <span className="relative z-10 shrink-0">
        <Gem className="h-5 w-5" />
      </span>
      <AnimatePresence>
        {!collapsed && (
          <motion.span
            initial={{ opacity: 0, x: -8 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -8 }}
            transition={{ duration: 0.15 }}
            className="relative z-10 flex flex-1 items-center justify-between whitespace-nowrap overflow-hidden"
          >
            DGO Points
            <ExternalLink className="ml-auto h-3.5 w-3.5 opacity-60" aria-hidden="true" />
          </motion.span>
        )}
      </AnimatePresence>
    </a>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      {collapsed && (
        <TooltipContent side="right">DGO Points (opens HRMS)</TooltipContent>
      )}
    </Tooltip>
  );
}

/*
 * The sidebar in groups (the user, 2026-12-12: "sidebar items need to be a better way instead of so many"): 30 links
 * folded into Dashboard and six groups. `navItems` stays the one list of pages (the header, the command palette and
 * the permission redirect read it); this only says which group each page is shown in. A page in no group shows on
 * its own, at the end — so a page added to `navItems` and forgotten here is never lost.
 */
export const NAV_GROUPS: { key: string; label: string; icon: React.ElementType; hrefs: string[] }[] = [
  { key: "leads",   label: "Leads",           icon: FileText,      hrefs: ["/leads", "/repeat-leads", "/moved-leads", "/inactive-leads", "/reminders", "/campaigns"] },
  { key: "talk",    label: "Calls & chat",    icon: MessageCircle, hrefs: ["/calls", "/training-calls", "/whatsapp"] },
  { key: "sales",   label: "Sales",           icon: Receipt,       hrefs: ["/closings", "/enrolments", "/balance-payments", "/students"] },
  { key: "money",   label: "Money",           icon: Coins,         hrefs: ["/commission", "/leaderboard", "/my-pay", "/wallet"] },
  { key: "mentors", label: "Mentors & rooms", icon: CalendarDays,  hrefs: ["/mentors", "/calendar", "/meeting-rooms"] },
  { key: "admin",   label: "Admin",           icon: Settings,      hrefs: ["/teams", "/users", "/courses", "/reports", "/activity", "/roles", "/settings"] },
];
/** Inside its group the first page of Leads reads "All leads" — the group itself is called Leads. */
const LABEL_IN_GROUP: Record<string, string> = { "/leads": "All leads" };

type VisibleItem = { href: string; label: string; icon: React.ElementType; allowed: boolean; badge: number };

/**
 * The pages this person may open, with each one's count — the filters the sidebar always had: Repeat leads only for
 * whoever verifies them, Moved leads for those who may move, Campaigns for a Super Admin, and a role's ticked boxes.
 */
export function useVisibleNav(): VisibleItem[] {
  const { hasPermission, user } = useAuthStore();
  const userId = user?._id ?? "";
  const { data: myStats } = useUserLeadStats(userId);
  const newLeadsCount = myStats?.assigned ?? 0;
  const { data: reminderCount = 0 } = useMyReminderCount();
  const { data: balanceDue = 0 } = useBalanceDueCount(hasPermission("balancePayments", "view"));
  const { data: repeatsWaiting = null } = useRepeatLeadCount();
  const { data: mayMove = false } = useMayMoveToCrm();
  // Your unread WhatsApp (2026-10-27).
  const { data: waUnread = 0 } = useWhatsAppUnread(hasPermission("whatsapp", "view"));
  const superAdmin = !!(user?.role?.isSystemRole && user.role.roleName === "Super Admin");
  return navItems.flatMap(({ href, label, icon, permModule }) => {
    if (href === "/repeat-leads" && repeatsWaiting === null) return [];
    if (href === "/moved-leads" && !mayMove) return [];
    if (href === "/campaigns" && !superAdmin) return [];
    const allowed = permModule === null ? true : hasPermission(permModule ?? href.split("/")[1], "view");
    if (!allowed) return [];
    const badge = href === "/leads" ? newLeadsCount : href === "/reminders" ? reminderCount : href === "/balance-payments" ? balanceDue
      : href === "/repeat-leads" ? (repeatsWaiting ?? 0) : href === "/whatsapp" ? waUnread : 0;
    return [{ href, label, icon, allowed, badge }];
  });
}

/** Live counts: the socket's notices refresh the lead, repeat and WhatsApp numbers. */
function useNavLiveCounts() {
  const { user } = useAuthStore();
  const userId = user?._id ?? "";
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!userId || typeof window === "undefined") return;
    const { accessToken } = useAuthStore.getState();
    if (!accessToken) return;
    const socket = getSocket(accessToken);
    function handleNotification(payload: { type?: string; data?: { type?: string } }) {
      // Old-style notices carry data.type; stored ones (notify()) carry type.
      const type = payload?.data?.type ?? payload?.type;
      if (type === "lead_assigned" || type === "inactive_lead_moved" || type === "new_lead") {
        queryClient.invalidateQueries({ queryKey: ["leads", "stats", userId] });
      }
      if (type === "repeat_lead") queryClient.invalidateQueries({ queryKey: ["repeat-leads"] });
    }
    // A WhatsApp message came in, the send queue moved, a tick turned blue (2026-12-07): the count refreshes at once.
    const handleWhatsApp = () => queryClient.invalidateQueries({ queryKey: ["whatsapp"] });
    socket.on("whatsapp_message", handleWhatsApp);
    socket.on("whatsapp_update", handleWhatsApp);
    socket.on("notification", handleNotification);
    return () => {
      socket.off("notification", handleNotification);
      socket.off("whatsapp_message", handleWhatsApp);
      socket.off("whatsapp_update", handleWhatsApp);
    };
  }, [userId, queryClient]);
}

const isActivePath = (pathname: string, href: string) => pathname === href || pathname.startsWith(href + "/");
const badgeText = (n: number) => (n > 99 ? "99+" : String(n));

interface NavLinksProps {
  collapsed?: boolean;
  onNavigate?: () => void;
}

function NavLink({ item, collapsed, nested, onNavigate }: { item: VisibleItem; collapsed: boolean; nested?: boolean; onNavigate?: () => void }) {
  const pathname = usePathname();
  const isActive = isActivePath(pathname, item.href);
  const Icon = item.icon;
  const label = nested ? LABEL_IN_GROUP[item.href] ?? item.label : item.label;
  const link = (
    <Link
      href={item.href}
      onClick={() => onNavigate?.()}
      className={cn(
        "relative flex items-center gap-3 rounded-lg font-medium transition-colors duration-150",
        nested && !collapsed ? "py-2 pl-11 pr-3 text-[13px]" : "px-3 py-2.5 text-sm",
        isActive ? "text-sidebar-primary-foreground" : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
      )}
    >
      {isActive && (
        <motion.div
          layoutId="nav-active-pill"
          className="absolute inset-0 rounded-lg bg-sidebar-primary shadow-sm"
          transition={{ type: "spring", stiffness: 500, damping: 40, mass: 0.8 }}
        />
      )}
      {(!nested || collapsed) && (
        <span className="relative z-10 shrink-0">
          <Icon className="h-5 w-5" />
          {item.badge > 0 && collapsed && (
            <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }}
              className="absolute -right-1 -top-1 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-red-900 text-[8px] font-bold text-white">
              {item.badge > 9 ? "9+" : item.badge}
            </motion.span>
          )}
        </span>
      )}
      {!collapsed && (
        <span className="relative z-10 flex flex-1 items-center justify-between overflow-hidden whitespace-nowrap">
          {label}
          {item.badge > 0 && (
            <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }}
              className="ml-auto flex h-5 min-w-[20px] items-center justify-center rounded-full bg-red-900 px-1.5 text-[10px] font-bold text-white">
              {badgeText(item.badge)}
            </motion.span>
          )}
        </span>
      )}
    </Link>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      {collapsed && (
        <TooltipContent side="right">
          <span className="flex items-center gap-1.5">
            {item.label}
            {item.badge > 0 && <span className="rounded-full bg-red-900 px-1.5 py-0.5 text-[9px] font-bold text-white">{item.badge}</span>}
          </span>
        </TooltipContent>
      )}
    </Tooltip>
  );
}

function NavLinks({ collapsed = false, onNavigate }: NavLinksProps) {
  const pathname = usePathname();
  useNavLiveCounts();
  const visible = useVisibleNav();
  const byHref = new Map(visible.map((v) => [v.href, v]));
  const grouped = new Set(NAV_GROUPS.flatMap((g) => g.hrefs));
  const groups = NAV_GROUPS.map((g) => ({ ...g, items: g.hrefs.map((h) => byHref.get(h)).filter((v): v is VisibleItem => !!v) }))
    .filter((g) => g.items.length > 0);
  const activeGroup = groups.find((g) => g.items.some((i) => isActivePath(pathname, i.href)))?.key ?? null;
  // One group open at a time: the one you are in, until you open another.
  const [open, setOpen] = useState<string | null>(activeGroup);
  useEffect(() => { if (activeGroup) setOpen(activeGroup); }, [activeGroup]);

  if (typeof window === "undefined") return null;
  const dashboard = byHref.get("/dashboard");
  const loose = visible.filter((v) => v.href !== "/dashboard" && !grouped.has(v.href));

  return (
    <nav className="flex-1 space-y-1 overflow-y-auto px-2 py-4">
      {dashboard && <NavLink item={dashboard} collapsed={collapsed} onNavigate={onNavigate} />}
      {groups.map((g) => {
        // A group with one page shows that page on its own.
        if (g.items.length === 1) return <NavLink key={g.key} item={g.items[0]} collapsed={collapsed} onNavigate={onNavigate} />;
        // Collapsed to icons: every page's icon, as before — no room for a group's name.
        if (collapsed) return g.items.map((i) => <NavLink key={i.href} item={i} collapsed onNavigate={onNavigate} />);
        const isOpen = open === g.key;
        const total = g.items.reduce((n, i) => n + i.badge, 0);
        const Icon = g.icon;
        return (
          <div key={g.key}>
            <motion.button
              type="button"
              whileTap={{ scale: 0.97 }}
              onClick={() => setOpen(isOpen ? null : g.key)}
              aria-expanded={isOpen}
              className={cn(
                "flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors duration-150",
                activeGroup === g.key && !isOpen ? "bg-sidebar-accent text-sidebar-foreground" : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
              )}
            >
              <Icon className="h-5 w-5 shrink-0" />
              <span className="flex-1 truncate text-left">{g.label}</span>
              {!isOpen && total > 0 && (
                <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }}
                  className="flex h-5 min-w-[20px] items-center justify-center rounded-full bg-red-900 px-1.5 text-[10px] font-bold text-white">
                  {badgeText(total)}
                </motion.span>
              )}
              <ChevronDown className={cn("h-4 w-4 shrink-0 opacity-60 transition-transform duration-200", isOpen && "rotate-180")} />
            </motion.button>
            <AnimatePresence initial={false}>
              {isOpen && (
                <motion.div
                  initial={{ opacity: 0, y: -4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.15 }}
                  className="space-y-0.5 py-0.5"
                >
                  {g.items.map((i) => <NavLink key={i.href} item={i} collapsed={false} nested onNavigate={onNavigate} />)}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        );
      })}
      {loose.map((i) => <NavLink key={i.href} item={i} collapsed={collapsed} onNavigate={onNavigate} />)}
      <DgoPointsLink collapsed={collapsed} onNavigate={onNavigate} />
    </nav>
  );
}

function Logo({ collapsed = false }: { collapsed?: boolean }) {
  return (
    <div className="flex h-16 items-center gap-3 border-b border-sidebar-border/10 px-4 shrink-0">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary">
        <DeltaMark className="h-5 w-5" color="hsl(var(--primary-foreground))" title="Remote CRM" />
      </div>
      <AnimatePresence>
        {!collapsed && (
          <motion.div
            initial={{ opacity: 0, x: -10 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -10 }}
            transition={{ duration: 0.15 }}
            className="overflow-hidden"
          >
            <p className="text-sm font-bold text-sidebar-foreground whitespace-nowrap">Remote CRM</p>
            <p className="text-xs text-muted-foreground whitespace-nowrap">Phase 4</p>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function UserProfileSection({ collapsed = false }: { collapsed?: boolean }) {
  const { user } = useAuthStore();

  const name: string = user?.name ?? "User";
  const parts = name.trim().split(/\s+/).slice(0, 2);
  const initials = parts.map((p) => p[0]).join("").toUpperCase() || "U";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const roleName: string = (user as any)?.role?.roleName ?? "User";

  return (
    <div className="border-t border-sidebar-border p-3 shrink-0">
      <AnimatePresence mode="wait">
        {collapsed ? (
          <motion.div
            key="avatar-only"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="flex justify-center py-1"
          >
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-primary text-primary-foreground text-xs font-bold shadow-sm">
              {initials}
            </div>
          </motion.div>
        ) : (
          <motion.div
            key="profile-card"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={{ duration: 0.2 }}
            className="rounded-xl border border-sidebar-border bg-sidebar-accent/40 p-3 space-y-3"
          >
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground text-sm font-bold shadow-sm">
                {initials}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-sidebar-foreground truncate leading-tight">
                  {name}
                </p>
                <p className="text-[11px] text-muted-foreground truncate leading-tight mt-0.5">
                  {roleName}
                </p>
              </div>
            </div>
            <button className="w-full rounded-lg bg-primary/10 px-3 py-2 text-xs font-semibold text-primary transition-colors hover:bg-primary/20 active:scale-[0.98]">
              <Link href="/profile">Profile Manage</Link>
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function DesktopSidebar() {
  const { sidebarCollapsed, toggleSidebarCollapsed } = useUiStore();
  if (typeof window === "undefined") return null;
  return (
    <TooltipProvider delayDuration={0}>
      <motion.aside
        animate={{ width: sidebarCollapsed ? 72 : 260 }}
        transition={{ duration: 0.25, ease: "easeInOut" }}
        className="relative hidden md:flex h-full flex-col bg-sidebar overflow-hidden rounded-r-3xl shadow-[2px_0_30px_rgba(0,0,0,0.35)] dark:shadow-[4px_0_32px_rgba(0,0,0,0.45)]"
      >
        <Logo collapsed={sidebarCollapsed} />
        <NavLinks collapsed={sidebarCollapsed} />
        <UserProfileSection collapsed={sidebarCollapsed} />
        {/* <div className="border-t border-sidebar-border p-2 shrink-0">
          <button
            onClick={toggleSidebarCollapsed}
            className="flex w-full items-center justify-center rounded-lg p-2 text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
          >
            {sidebarCollapsed ? (
              <ChevronRight className="h-4 w-4" />
            ) : (
              <ChevronLeft className="h-4 w-4" />
            )}
          </button>
        </div> */}
      </motion.aside>
    </TooltipProvider>
  );
}

/**
 * More (2026-12-12): every group, as a sheet from the bottom of the phone — opened from the dock's More, closed with
 * its ✕, a drag down, or by picking a page.
 */
function MobileDrawer() {
  const { mobileDrawerOpen, setMobileDrawerOpen } = useUiStore();

  return (
    <Drawer open={mobileDrawerOpen} onOpenChange={setMobileDrawerOpen}>
      <DrawerContent className="flex max-h-[85dvh] flex-col bg-sidebar">
        <div className="flex items-center justify-between px-4 pb-1 pt-3 shrink-0">
          <div className="flex items-center gap-3">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary">
              <DeltaMark className="h-4 w-4" color="hsl(var(--primary-foreground))" title="Remote CRM" />
            </div>
            <p className="text-sm font-bold text-sidebar-foreground">Remote CRM</p>
          </div>
          <button
            onClick={() => setMobileDrawerOpen(false)}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-sidebar-accent text-muted-foreground transition-colors hover:text-sidebar-foreground"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <TooltipProvider delayDuration={0}>
          <NavLinks onNavigate={() => setMobileDrawerOpen(false)} />
        </TooltipProvider>
        <UserProfileSection />
      </DrawerContent>
    </Drawer>
  );
}

/** The phone's dock (the user, 2026-12-12: "a bottom dock, Apple style"): four pages and More. */
const DOCK: { href: string; label: string; icon: React.ElementType }[] = [
  { href: "/dashboard", label: "Home", icon: LayoutDashboard },
  { href: "/leads", label: "Leads", icon: FileText },
  { href: "/whatsapp", label: "Chat", icon: MessageCircle },
  { href: "/calls", label: "Calls", icon: PhoneCall },
];

function MobileDock() {
  const pathname = usePathname();
  const { mobileDrawerOpen, setMobileDrawerOpen } = useUiStore();
  const visible = useVisibleNav();
  const byHref = new Map(visible.map((v) => [v.href, v]));
  const items = DOCK.filter((d) => byHref.has(d.href));
  // Whatever is waiting on a page not in the dock shows on More.
  const elsewhere = visible.filter((v) => !DOCK.some((d) => d.href === v.href)).reduce((n, v) => n + v.badge, 0);
  const onDockPage = DOCK.some((d) => isActivePath(pathname, d.href));
  if (typeof window === "undefined") return null;

  const cell = (key: string, label: string, Icon: React.ElementType, active: boolean, badge: number) => (
    <span className={cn("relative flex flex-col items-center gap-0.5 px-2 py-1.5 text-[10px] font-medium transition-colors", active ? "text-primary" : "text-muted-foreground")}>
      {active && <motion.span layoutId="dock-active" className="absolute inset-0 rounded-xl bg-primary/10" transition={{ type: "spring", stiffness: 500, damping: 40 }} />}
      <span className="relative">
        <Icon className="h-[22px] w-[22px]" />
        {badge > 0 && (
          <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }}
            className="absolute -right-2.5 -top-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-red-600 px-1 text-[9px] font-bold text-white">
            {badgeText(badge)}
          </motion.span>
        )}
      </span>
      <span className="relative" key={key}>{label}</span>
    </span>
  );

  return (
    <nav
      aria-label="Main"
      className="fixed inset-x-3 bottom-[max(12px,env(safe-area-inset-bottom))] z-40 flex items-center justify-around rounded-[22px] border border-border/60 bg-background/80 px-1 py-1 shadow-[0_8px_30px_rgba(0,0,0,0.18)] backdrop-blur-xl md:hidden"
    >
      {items.map((d) => {
        const active = isActivePath(pathname, d.href);
        return (
          <motion.div key={d.href} whileTap={{ scale: 0.9 }}>
            <Link href={d.href} aria-current={active ? "page" : undefined}>
              {cell(d.href, d.label, d.icon, active, byHref.get(d.href)?.badge ?? 0)}
            </Link>
          </motion.div>
        );
      })}
      <motion.button type="button" whileTap={{ scale: 0.9 }} onClick={() => setMobileDrawerOpen(true)} aria-label="More pages">
        {cell("more", "More", LayoutGrid, mobileDrawerOpen || !onDockPage, elsewhere)}
      </motion.button>
    </nav>
  );
}

export function Sidebar() {
  return (
    <>
      <DesktopSidebar />
      <MobileDrawer />
      <MobileDock />
    </>
  );
}
