import { Outlet, useLocation } from "react-router";
import { MarketingFooter, PublicHeader } from "@/features/marketing/navigation";

function SkipLink() {
  return (
    <a className="skip-link" href="#main-content">
      Skip to content
    </a>
  );
}

export function PublicLayout() {
  const { pathname } = useLocation();
  return (
    <div className="site-layout">
      <SkipLink />
      <PublicHeader />
      <main id="main-content" tabIndex={-1}>
        <Outlet />
      </main>
      {pathname === "/" && <MarketingFooter />}
    </div>
  );
}
