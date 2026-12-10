import { Link, useNavigate } from "react-router";
import { useRef, useState } from "react";
import { EmptyState, PageContainer } from "@/components/common/states";
import { Button, ButtonLink } from "@/components/ui/fields";
import { LogoutConfirmation } from "@/features/session/account-menu";
import { useSession } from "@/features/session/use-session";

export function UnauthorizedScreen() {
  const { session, snapshot } = useSession();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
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
            ref={trigger}
            onClick={() => setConfirm(true)}
          >
            Sign out
          </Button>
        )}
        {confirm && (
          <LogoutConfirmation
            returnFocus={() => trigger.current}
            close={() => {
              setConfirm(false);
              const current = session.getSnapshot();
              if (
                current.status === "anonymous" &&
                current.reason === "signed-out"
              )
                void navigate("/login", {
                  replace: true,
                  state: { reason: "signed-out" },
                });
            }}
          />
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
