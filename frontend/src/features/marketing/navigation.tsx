import { Menu, X } from "lucide-react";
import { useState } from "react";
import { Link, useLocation } from "react-router";
import { Brand } from "@/components/common/brand";
import { ThemeSwitcher } from "@/components/common/theme-switcher";
import { ButtonLink } from "@/components/ui/fields";
import "./marketing.css";

const links = [
  ["product", "Product"],
  ["how-it-works", "How It Works"],
  ["use-cases", "Use Cases"],
  ["faq", "FAQ"],
] as const;

function SectionLinks({ onSelect }: { onSelect?: () => void }) {
  return links.map(([id, label]) => (
    <a href={`#${id}`} onClick={onSelect} key={id}>
      {label}
    </a>
  ));
}

export function PublicHeader() {
  const { pathname } = useLocation();
  const home = pathname === "/";
  const [expanded, setExpanded] = useState(false);
  return (
    <header
      className={`site-header public-header ${home ? "public-header--sticky" : ""}`}
    >
      <div className="page-container header-inner public-header-inner">
        <Brand />
        {home && (
          <nav className="section-navigation" aria-label="Page sections">
            <SectionLinks />
          </nav>
        )}
        <nav aria-label="Public navigation" className="header-actions">
          {home && (
            <button
              aria-label={expanded ? "Close navigation" : "Open navigation"}
              aria-expanded={expanded}
              aria-controls="mobile-sections"
              className="icon-button mobile-menu-toggle"
              onKeyDown={(event) => {
                if (event.key === "Escape") setExpanded(false);
              }}
              onClick={() => setExpanded(!expanded)}
              type="button"
            >
              {expanded ? (
                <X size={19} aria-hidden />
              ) : (
                <Menu size={19} aria-hidden />
              )}
            </button>
          )}
          <Link to="/login" className="nav-link public-login-link">
            Sign in
          </Link>
          <ButtonLink variant="secondary">
            <Link to="/register">Get started</Link>
          </ButtonLink>
          <ThemeSwitcher />
        </nav>
      </div>
      {home && (
        <nav
          hidden={!expanded}
          className="mobile-sections"
          id="mobile-sections"
          aria-label="Mobile page sections"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setExpanded(false);
              document
                .querySelector<HTMLButtonElement>(".mobile-menu-toggle")
                ?.focus();
            }
          }}
        >
          <SectionLinks onSelect={() => setExpanded(false)} />
          <Link to="/login" onClick={() => setExpanded(false)}>
            Sign in
          </Link>
        </nav>
      )}
    </header>
  );
}

export function MarketingFooter() {
  return (
    <footer className="marketing-footer">
      <div className="page-container footer-inner">
        <div>
          <Brand />
          <p className="muted">© {new Date().getFullYear()} VOXORA</p>
        </div>
        <nav aria-label="Footer navigation">
          <SectionLinks />
          <Link to="/login">Sign in</Link>
          <Link to="/register">Get started</Link>
          <Link to="/admin/login">Admin login</Link>
        </nav>
      </div>
    </footer>
  );
}
