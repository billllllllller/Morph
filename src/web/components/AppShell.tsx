import { useEffect, useState, type PropsWithChildren } from "react";
import {
  Boxes,
  Braces,
  Command,
  Gauge,
  Menu,
  PlayCircle,
  Sparkles,
  Workflow,
  X
} from "lucide-react";
import { NavLink, useLocation } from "react-router-dom";
import { integrationApi } from "@web/lib/api";

const navigation = [
  { to: "/", label: "Home", icon: Gauge, end: true },
  { to: "/workflows", label: "Workflows", icon: Workflow },
  { to: "/capabilities", label: "Capabilities", icon: Boxes },
  { to: "/runtime", label: "Runs", icon: PlayCircle },
  { to: "/agent-integration", label: "Agent", icon: Braces }
];

const routeLabels: Record<string, string> = {
  "/": "Home",
  "/capabilities": "Capabilities",
  "/workflows": "Workflows",
  "/runtime": "Runs",
  "/agent-integration": "Agent"
};

function ProductMark() {
  return (
    <div className="product-mark" aria-label="Morph">
      <span className="product-mark__glyph">
        <Sparkles size={17} strokeWidth={2.4} />
      </span>
      <span className="product-mark__word">morph</span>
    </div>
  );
}

function Navigation({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <nav className="app-nav" aria-label="Primary navigation">
      <span className="nav-section-label">Workspace</span>
      {navigation.map(({ to, label, icon: Icon, end }) => (
        <NavLink
          key={to}
          to={to}
          end={end}
          onClick={onNavigate}
          data-label={label}
          className={({ isActive }) => `nav-link ${isActive ? "is-active" : ""}`}
        >
          <Icon size={18} />
          <span>{label}</span>
        </NavLink>
      ))}
    </nav>
  );
}

export function AppShell({ children }: PropsWithChildren) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [gatewayState, setGatewayState] = useState<"checking" | "configured" | "not_configured" | "unavailable">("checking");
  const location = useLocation();

  useEffect(() => {
    setMobileOpen(false);
    window.scrollTo({ top: 0, left: 0 });
  }, [location.pathname]);

  useEffect(() => {
    let active = true;
    void integrationApi.getAgent()
      .then((integration) => {
        if (active) setGatewayState(integration.configured ? "configured" : "not_configured");
      })
      .catch(() => {
        if (active) setGatewayState("unavailable");
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="app-shell">
      <div className="shell-ambient" aria-hidden="true"><i /><i /><i /></div>
      <aside className="sidebar">
        <div className="sidebar__header">
          <ProductMark />
        </div>
        <Navigation />
        <div className="sidebar__footer">
          <div className="trust-card">
            <span className="trust-card__icon">
              <Command size={16} />
            </span>
            <div>
              <strong>{gatewayState === "configured" ? "Agent gateway configured" : "Controlled execution"}</strong>
              <span>{gatewayState === "configured" ? "Bounded proposals. Morph-owned effects." : "Every effect passes through the shared gate."}</span>
            </div>
            <i className={gatewayState === "configured" ? "is-live" : ""} />
          </div>
          <div className="workspace-switcher" aria-label="Current workspace">
            <span className="workspace-avatar">M</span>
            <span>
              <strong>Morph Lab</strong>
              <small>Demo environment</small>
            </span>
          </div>
        </div>
      </aside>

      <header className="mobile-header">
        <ProductMark />
        <div className="mobile-header__actions">
          <span
            className={`mobile-live-dot ${gatewayState === "configured" ? "is-live" : ""}`}
            aria-label={gatewayState === "configured" ? "Agent gateway configured" : gatewayState === "not_configured" ? "Agent gateway not configured" : "Agent gateway status unavailable"}
          />
          <button className="icon-button" type="button" onClick={() => setMobileOpen(true)} aria-label="Open menu">
            <Menu size={20} />
          </button>
        </div>
      </header>

      {mobileOpen ? (
        <div className="mobile-drawer" role="dialog" aria-modal="true" aria-label="Navigation menu">
          <button className="mobile-drawer__backdrop" onClick={() => setMobileOpen(false)} aria-label="Close menu" />
          <div className="mobile-drawer__panel">
            <div className="mobile-drawer__header">
              <ProductMark />
              <button className="icon-button" type="button" onClick={() => setMobileOpen(false)} aria-label="Close menu">
                <X size={19} />
              </button>
            </div>
            <Navigation onNavigate={() => setMobileOpen(false)} />
          </div>
        </div>
      ) : null}

      <div className="app-body">
        <div className="topbar">
          <div>
            <span className="topbar__context">Morph Lab</span>
            <strong>{routeLabels[location.pathname] ?? "Workspace"}</strong>
          </div>
          <div className="topbar__actions">
            <span className={`runtime-signal ${gatewayState === "configured" ? "is-live" : gatewayState === "not_configured" ? "is-offline" : ""}`}>
              <i />
              <span>{gatewayState === "configured"
                ? "Gateway configured"
                : gatewayState === "not_configured"
                  ? "Gateway not configured"
                  : gatewayState === "unavailable" ? "Gateway status unavailable" : "Checking gateway"}</span>
            </span>
          </div>
        </div>
        <main className="app-main">{children}</main>
      </div>

      <nav className="mobile-bottom-nav" aria-label="Mobile navigation">
        {navigation.slice(0, 4).map(({ to, label, icon: Icon, end }) => (
          <NavLink key={to} to={to} end={end} className={({ isActive }) => (isActive ? "is-active" : "")}>
            <Icon size={19} />
            <span>{label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
