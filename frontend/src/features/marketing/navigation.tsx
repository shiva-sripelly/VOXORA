import { Menu, X } from "lucide-react";
import { useState, useEffect } from "react";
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

function SectionLinks({
  onSelect,
  active,
}: {
  onSelect?: () => void;
  active?: string;
}) {
  return links.map(([id, label]) => (
    <a
      aria-current={active === id ? "location" : undefined}
      href={`#${id}`}
      onClick={onSelect}
      key={id}
    >
      {label}
    </a>
  ));
}

export function PublicHeader() {
  const { pathname } = useLocation();
  const home = pathname === "/";
  const [expanded, setExpanded] = useState(false);
  const [section, setSection] = useState("");
  useEffect(() => {
    if (!home) return;
    let frame = 0;
    function update() {
      frame = 0;
      let current = "";
      for (const [id] of links) {
        const el = document.getElementById(id);
        if (el && el.getBoundingClientRect().top <= window.innerHeight * 0.35)
          current = id;
      }
      setSection(current || (window.scrollY > 20 ? "hero" : ""));
    }
    function scroll() {
      if (!frame) frame = requestAnimationFrame(update);
    }
    window.addEventListener("scroll", scroll, { passive: true });
    scroll();
    return () => {
      window.removeEventListener("scroll", scroll);
      cancelAnimationFrame(frame);
    };
  }, [home]);
  return (
    <header
      className={`site-header public-header ${home ? "public-header--sticky " + (section ? "scrolled" : "") : ""}`}
    >
      <div className="page-container header-inner public-header-inner">
        <Brand />
        {home && (
          <nav className="section-navigation" aria-label="Page sections">
            <SectionLinks active={section} />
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
          <SectionLinks active={section} onSelect={() => setExpanded(false)} />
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
