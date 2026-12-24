import { useEffect, useRef, useState } from "react";
import type { ClipboardEvent, KeyboardEvent } from "react";
import { Link } from "react-router";
import { Badge, Button } from "@/components/ui/fields";
import type { ApiClient } from "@/services/api/client";
import { privateQueryKey } from "@/features/session/session";
import {
  portalReads,
  usePortalMutation,
  usePortalQuery,
  useTenantSession,
} from "./api";
import type { Business, OTPChallenge } from "./api";
import { Feedback, Load, Panel, PortalHeading, toDate } from "./ui";

const requestOtp = (api: ApiClient) =>
  api.request<OTPChallenge>("/business/phone/verification/request", {
    method: "POST",
  });
const confirmOtp = (api: ApiClient, code: string) =>
  api.request<{ verified: true; phone: string }, { code: string }>(
    "/business/phone/verification/confirm",
    { method: "POST", data: { code } },
  );
const activate = (api: ApiClient) =>
  api.request<{ active: true }>("/business/activate", { method: "POST" });

export function OtpInput({
  code,
  onChange,
  disabled,
}: {
  code: string[];
  onChange: (code: string[]) => void;
  disabled?: boolean;
}) {
  const inputs = useRef<Array<HTMLInputElement | null>>([]);
  function distribute(index: number, raw: string) {
    const digits = raw.replace(/\D/g, "");
    if (!digits) return;
    const start = digits.length >= 6 ? 0 : index;
    const next = code.slice();
    Array.from(digits.slice(0, 6 - start)).forEach((digit, offset) => {
      next[start + offset] = digit;
    });
    onChange(next);
    inputs.current[Math.min(5, start + digits.length)]?.focus();
  }
  function key(event: KeyboardEvent<HTMLInputElement>, index: number) {
    const previous = index - 1;
    if (event.key === "Backspace" && !code[index] && previous >= 0) {
      const next = code.slice();
      next[previous] = "";
      onChange(next);
      inputs.current[previous]?.focus();
      event.preventDefault();
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      inputs.current[index + (event.key === "ArrowLeft" ? -1 : 1)]?.focus();
      event.preventDefault();
    }
  }
  function paste(event: ClipboardEvent<HTMLInputElement>, index: number) {
    event.preventDefault();
    distribute(index, event.clipboardData.getData("text"));
  }
  return (
    <fieldset className="otp-fieldset">
      <legend>Verification code</legend>
      <div className="otp-inputs">
        {code.map((digit, index) => (
          <input
            key={index}
            ref={(input) => {
              inputs.current[index] = input;
            }}
            className="field"
            inputMode="numeric"
            autoComplete={index === 0 ? "one-time-code" : "off"}
            aria-label={`Digit ${index + 1} of 6`}
            disabled={disabled}
            value={digit}
            onFocus={(event) => event.target.select()}
            onPaste={(event) => paste(event, index)}
            onKeyDown={(event) => key(event, index)}
            onChange={(event) => {
              if (event.target.value) distribute(index, event.target.value);
              else {
                const next = code.slice();
                next[index] = "";
                onChange(next);
              }
            }}
          />
        ))}
      </div>
    </fieldset>
  );
}

const emptyCode = (): string[] => Array.from({ length: 6 }, () => "");

export function PhoneVerification({ business }: { business: Business }) {
  const { owner, queryClient, scope } = useTenantSession();
  const request = usePortalMutation(requestOtp, ["business", "readiness"]);
  const confirm = usePortalMutation(confirmOtp, ["business", "readiness"]);
  const [code, setCode] = useState(emptyCode);
  const [challenge, setChallenge] = useState<OTPChallenge>();
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(0);
  const expiresAt =
    challenge?.phone === business.phone && challenge
      ? +toDate(challenge.expires_at)
      : 0;
  const pending =
    business.phone_verification_status === "pending" &&
    !business.phone_verified;
  const expired = pending && expiresAt > 0 && expiresAt <= now;
  const cooldown = Math.max(0, Math.ceil((resendAt - now) / 1000));

  useEffect(() => {
    if (resendAt <= 0) return;
    const tick = () => {
      const time = Date.now();
      setNow(time);
      if (time >= Math.max(resendAt, expiresAt)) clearInterval(timer);
    };
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [resendAt, expiresAt]);

  function send() {
    if (
      !owner ||
      request.isPending ||
      confirm.isPending ||
      cooldown ||
      !business.phone
    )
      return;
    confirm.reset();
    request.mutate(undefined, {
      onSuccess: (result) => {
        const time = Date.now();
        setNow(time);
        setResendAt(time + 60_000);
        setChallenge(result);
        setCode(emptyCode());
      },
    });
  }

  function verify() {
    if (
      !owner ||
      !pending ||
      expired ||
      code.some((digit) => !digit) ||
      request.isPending ||
      confirm.isPending
    )
      return;
    confirm.mutate(code.join(""), {
      onError: () => {
        void queryClient.invalidateQueries({
          queryKey: privateQueryKey(scope, "business"),
        });
      },
      onSuccess: () => {
        setCode(emptyCode());
      },
    });
  }

  return (
    <div className="portal-stack">
      <div className="portal-inline">
        <span>{business.phone ?? "No phone configured"}</span>
        <Badge
          tone={
            business.phone_verified
              ? "success"
              : pending
                ? "warning"
                : "neutral"
          }
        >
          {business.phone_verified
            ? "Verified"
            : pending
              ? "Code pending"
              : "Unverified"}
        </Badge>
      </div>
      {owner && !business.phone_verified && (
        <>
          {!business.phone && (
            <p className="muted">
              Save the business phone before requesting a code.
            </p>
          )}
          {pending && (
            <form
              className="portal-form"
              onSubmit={(event) => {
                event.preventDefault();
                verify();
              }}
            >
              <OtpInput
                code={code}
                onChange={setCode}
                disabled={confirm.isPending || expired}
              />
              {expiresAt > 0 && !expired && (
                <p className="muted portal-caption">
                  Code expires at{" "}
                  {new Date(expiresAt).toLocaleTimeString([], {
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                  .
                </p>
              )}
              {expired && (
                <p role="status" className="muted">
                  The code has expired. Request a new one.
                </p>
              )}
              <Button
                type="submit"
                loading={confirm.isPending}
                disabled={
                  expired || code.some((digit) => !digit) || request.isPending
                }
              >
                Verify phone
              </Button>
            </form>
          )}
          <div className="portal-inline">
            <Button
              variant="secondary"
              loading={request.isPending}
              disabled={
                !business.phone || Boolean(cooldown) || confirm.isPending
              }
              onClick={send}
            >
              {cooldown
                ? `Resend available in ${cooldown}s`
                : pending
                  ? "Resend code"
                  : "Send verification code"}
            </Button>
          </div>
        </>
      )}
      <Feedback
        error={confirm.error ?? request.error}
        success={
          confirm.isSuccess
            ? "Business phone verified."
            : request.isSuccess && pending
              ? "Verification code sent."
              : undefined
        }
      />
    </div>
  );
}

const actions = [
  {
    label: "Business profile",
    detail: "Confirm your business details and timezone.",
    to: "/app/settings",
  },
  {
    label: "Operating hours",
    detail: "Set when your business is open.",
    to: "/app/hours",
    requirement: "operating hours",
  },
  {
    label: "Phone verification",
    detail: "Verify the business phone by SMS.",
    to: "/app/settings",
    requirement: ["business phone", "verified business phone"],
  },
  {
    label: "Services",
    detail: "Add at least one service and duration.",
    to: "/app/services",
    requirement: "at least one service",
  },
  {
    label: "Staff",
    detail: "Add at least one staff member.",
    to: "/app/staff",
    requirement: "at least one staff member",
  },
  {
    label: "Business knowledge",
    detail: "Provide at least one item for the receptionist to reference.",
    to: "/app/knowledge",
    requirement: "knowledge base content",
  },
  {
    label: "Business policies",
    detail: "Define the policies the receptionist should use.",
    to: "/app/settings",
    requirement: "business policies",
  },
] as const;

export function Onboarding() {
  const business = usePortalQuery("business", portalReads.business);
  const readiness = usePortalQuery("readiness", portalReads.readiness);
  const action = usePortalMutation(activate, ["business", "readiness"]);
  const { owner } = useTenantSession();
  const missing = readiness.data?.missing ?? [];
  const actionsMissing = actions.filter(
    (item) =>
      "requirement" in item &&
      (typeof item.requirement === "string"
        ? [item.requirement]
        : item.requirement
      ).some((value) => missing.includes(value)),
  ).length;

  return (
    <>
      <PortalHeading
        title="Receptionist onboarding"
        summary="Complete the requirements reported by the backend before activating your receptionist."
      />
      <Load queries={[business, readiness]}>
        {business.data && readiness.data && (
          <div className="portal-grid portal-grid--dashboard">
            <Panel
              title="Setup checklist"
              summary={`${actions.length - actionsMissing - 1} of ${actions.length - 1} activation requirements met`}
            >
              <progress
                className="portal-progress"
                value={actions.length - actionsMissing - 1}
                max={actions.length - 1}
                aria-label="Activation requirements completed"
              />
              <ul className="portal-checklist">
                {actions.map((item) => {
                  const required = "requirement" in item;
                  const open =
                    required &&
                    (typeof item.requirement === "string"
                      ? [item.requirement]
                      : item.requirement
                    ).some((value) => missing.includes(value));
                  return (
                    <li key={item.label}>
                      <div>
                        <Link to={item.to}>{item.label}</Link>
                        <p>{item.detail}</p>
                      </div>
                      <Badge
                        tone={
                          !required ? "neutral" : open ? "warning" : "success"
                        }
                      >
                        {!required ? "Review" : open ? "Needed" : "Complete"}
                      </Badge>
                    </li>
                  );
                })}
              </ul>
            </Panel>
            <div className="portal-stack">
              <Panel title="Verify business phone">
                <PhoneVerification business={business.data} />
              </Panel>
              <Panel title="Activation">
                <div className="portal-stack">
                  <Badge
                    tone={
                      business.data.receptionist_active ? "success" : "neutral"
                    }
                  >
                    {business.data.receptionist_active
                      ? "Activated"
                      : "Not activated"}
                  </Badge>
                  <p className="muted">
                    Activation enables the business profile.{" "}
                    {readiness.data.telephony_configured
                      ? "An inbound route is configured. Verify live calling before use."
                      : "No configured inbound route. Ask your operator to connect SIP and map a number to this business."}
                  </p>
                  {missing.length > 0 && (
                    <ul className="portal-list">
                      {missing.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  )}
                  <Button
                    loading={action.isPending}
                    disabled={
                      !owner ||
                      !readiness.data.ready ||
                      business.data.receptionist_active
                    }
                    onClick={() =>
                      action.mutate(undefined, {
                        onError: () => {
                          void readiness.refetch();
                        },
                      })
                    }
                  >
                    Activate receptionist
                  </Button>
                  <Feedback
                    error={action.error}
                    success={
                      action.isSuccess && business.data.receptionist_active
                        ? "Receptionist activated."
                        : undefined
                    }
                  />
                </div>
              </Panel>
            </div>
          </div>
        )}
      </Load>
    </>
  );
}
