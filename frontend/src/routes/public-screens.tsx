import { Link, useNavigate } from "react-router";
import { useState } from "react";
import { EmptyState, PageContainer } from "@/components/common/states";
import { Button, ButtonLink } from "@/components/ui/fields";
import { useSession } from "@/features/session/use-session";

export function UnauthorizedScreen() {
  const { session, snapshot } = useSession();
  const navigate = useNavigate();
  const [error, setError] = useState(false);
  return (
    <PageContainer>
      <EmptyState
        title="Access denied"
        description="This workspace requires a different permission."
      >
        <ButtonLink variant="secondary">
          <Link to="/">Go to VOXORA home</Link>
        </ButtonLink>
        {snapshot.status === "authenticated" && (
          <Button
            variant="ghost"
            onClick={() => {
              setError(false);
              void session
                .signOutCurrent()
                .then(() =>
                  navigate("/login", {
                    replace: true,
                    state: { reason: "signed-out" },
                  }),
                )
                .catch(() => setError(true));
            }}
          >
            Sign out
          </Button>
        )}
        {error && (
          <p role="alert">VOXORA could not confirm sign-out. Try again.</p>
        )}
      </EmptyState>
    </PageContainer>
  );
}
export function NotFoundScreen() {
  return (
    <PageContainer>
      <EmptyState
        title="Page not found"
        description="The page you requested is unavailable."
      >
        <ButtonLink variant="secondary">
          <Link to="/">Go to VOXORA home</Link>
        </ButtonLink>
      </EmptyState>
    </PageContainer>
  );
}
