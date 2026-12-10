import { useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { Link, useLocation, useNavigate } from "react-router";
import { ArrowLeft, ArrowRight, Eye, EyeOff } from "lucide-react";
import { z } from "zod";
import {
  Button,
  ButtonLink,
  FieldErrorMessage,
  Input,
  Label,
} from "@/components/ui/fields";
import { ActionPopup, usePopup } from "@/components/ui/popups";
import { useSession } from "@/features/session/use-session";
import type { AuthRequest } from "@/services/api/auth";
import { normalizeApiError } from "@/services/api/errors";
import "./auth.css";

type Fields = {
  email: string;
  password: string;
  confirmation: string;
  business_name: string;
  industry: string;
  timezone: string;
};

const email = z.string().trim().pipe(z.email("Enter a valid email address."));
const loginSchema = z.object({
  email,
  password: z
    .string()
    .min(1, "Enter your password.")
    .max(128, "Use at most 128 characters."),
});
const registerSchema = loginSchema
  .extend({
    password: z
      .string()
      .min(10, "Use at least 10 characters.")
      .max(128, "Use at most 128 characters."),
    confirmation: z.string(),
    business_name: z
      .string()
      .trim()
      .min(1, "Enter your business name.")
      .max(200, "Use at most 200 characters."),
    industry: z
      .string()
      .trim()
      .transform((value) => value || "general"),
    timezone: z.string().trim().min(1, "Choose or enter an IANA timezone."),
  })
  .refine((data) => data.password === data.confirmation, {
    path: ["confirmation"],
    message: "Passwords must match.",
  });

const industries = [
  "Healthcare & dental",
  "Salons & spas",
  "Real estate",
  "Professional services",
  "Hospitality",
  "Automotive services",
  "General",
];
const browserTimezone =
  Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const timezones = Array.from(
  new Set([
    "UTC",
    browserTimezone,
    ...(typeof Intl.supportedValuesOf === "function"
      ? Intl.supportedValuesOf("timeZone")
      : []),
  ]),
);
const fieldNames = new Set([
  "email",
  "password",
  "confirmation",
  "business_name",
  "industry",
  "timezone",
]);

function isField(value: unknown): value is keyof Fields {
  return typeof value === "string" && fieldNames.has(value);
}

export function AuthScreen({ kind }: { kind: AuthRequest["kind"] }) {
  const { session } = useSession();
  const { state } = useLocation();
  const navigate = useNavigate();
  const show = usePopup();
  const registration = kind === "register";
  const admin = kind === "admin-login";
  const [visible, setVisible] = useState(false);
  const [confirmationVisible, setConfirmationVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const reason: unknown = state?.reason;
  const signedOut = reason === "signed-out" || reason === "signed-out-all";
  const confirmLogout = !registration && signedOut;
  const closeLogout = () => {
    void navigate(admin ? "/admin/login" : "/login", { replace: true });
  };

  const {
    register,
    handleSubmit,
    setError,
    setFocus,
    clearErrors,
    formState: { errors },
  } = useForm<Fields>({
    defaultValues: {
      email: "",
      password: "",
      confirmation: "",
      business_name: "",
      industry: "",
      timezone: browserTimezone,
    },
  });

  useEffect(() => () => request.current?.abort(), []);

  async function submit(values: Fields) {
    if (request.current) return;
    clearErrors();
    const parsed = registration
      ? { kind: "register" as const, result: registerSchema.safeParse(values) }
      : { kind: "login" as const, result: loginSchema.safeParse(values) };
    if (!parsed.result.success) {
      let first: keyof Fields | undefined;
      for (const issue of parsed.result.error.issues) {
        const field = issue.path[0];
        if (isField(field)) {
          first ??= field;
          setError(field, { message: issue.message });
        }
      }
      if (first) setFocus(first);
      return;
    }

    const { email: address, password } = parsed.result.data;
    let input: AuthRequest = {
      kind: admin ? "admin-login" : "login",
      data: { email: address, password },
    };
    if (parsed.kind === "register") {
      const { business_name, industry, timezone } = parsed.result.data;
      input = {
        kind: "register",
        data: { email: address, password, business_name, industry, timezone },
      };
    }

    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      await session.authenticate(input, controller.signal);
    } catch (failure) {
      if (controller.signal.aborted) return;
      const apiError = normalizeApiError(failure);
      if (apiError.code === "cancelled") return;
      let first: keyof Fields | undefined;
      for (const issue of apiError.issues) {
        const field = issue.path[0];
        if (isField(field)) {
          first ??= field;
          setError(field, { message: issue.message });
        }
      }
      if (first) setFocus(first);
      else {
        const uncertain =
          registration &&
          (apiError.code === "timeout" ||
            apiError.code === "network" ||
            (apiError.status ?? 0) >= 500);
        const message = uncertain
          ? "VOXORA could not confirm registration. If your account was created, you can sign in before trying again."
          : apiError.message;
        show({
          tone: "error",
          title: registration
            ? "Unable to create account"
            : "Unable to sign in",
          description: message,
          primary: { label: "Close" },
        });
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  }

  const passwordField = (name: "password" | "confirmation") => {
    const primary = name === "password";
    const showing = primary ? visible : confirmationVisible;
    const label = primary ? "Password" : "Confirm password";
    const hint = primary && registration ? "password-hint" : undefined;
    const describedBy =
      [hint, errors[name] && `${name}-error`].filter(Boolean).join(" ") ||
      undefined;
    return (
      <div className="auth-field">
        <Label htmlFor={name}>{label}</Label>
        <div className="password-control">
          <Input
            id={name}
            required
            type={showing ? "text" : "password"}
            autoComplete={registration ? "new-password" : "current-password"}
            aria-invalid={Boolean(errors[name])}
            aria-describedby={describedBy}
            {...register(name)}
          />
          <button
            type="button"
            className="icon-button password-toggle"
            aria-label={
              primary
                ? showing
                  ? "Hide password"
                  : "Show password"
                : showing
                  ? "Hide password confirmation"
                  : "Show password confirmation"
            }
            onClick={() =>
              (primary ? setVisible : setConfirmationVisible)((value) => !value)
            }
          >
            {showing ? (
              <EyeOff size={18} aria-hidden />
            ) : (
              <Eye size={18} aria-hidden />
            )}
          </button>
        </div>
        {hint && (
          <p className="auth-hint" id={hint}>
            Use 10–128 characters.
          </p>
        )}
        <FieldErrorMessage id={`${name}-error`} error={errors[name]} />
      </div>
    );
  };

  return (
    <section
      className={`auth-grid ${registration ? "auth-grid--register" : ""}`}
    >
      <aside className="auth-art">
        <div className="auth-art-content">
          <p className="marketing-kicker">The VOXORA workspace</p>
          <p className="auth-art-title">
            Better conversations start with your business.
          </p>
          <p>
            Give your receptionist the knowledge, services, and hours it needs
            to answer with confidence.
          </p>
        </div>
        <svg
          aria-hidden="true"
          viewBox="0 0 580 360"
          className="auth-wave"
          preserveAspectRatio="xMidYMid slice"
        >
          <path
            d="M0 187H105l23-24 25 53 31-111 34 173 38-231 36 266 34-198 31 101 28-53 23 24h172"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          />
          <path
            d="M0 187H105l23-24 25 53 31-111 34 173 38-231 36 266 34-198 31 101 28-53 23 24h172"
            fill="none"
            stroke="currentColor"
            strokeWidth="14"
            opacity=".08"
          />
          <circle
            cx="293"
            cy="185"
            r="142"
            fill="none"
            stroke="currentColor"
            opacity=".18"
          />
          <circle
            cx="293"
            cy="185"
            r="176"
            fill="none"
            stroke="currentColor"
            opacity=".1"
          />
        </svg>
      </aside>
      <div className="auth-content">
        {admin && (
          <ButtonLink variant="secondary">
            <Link to="/" className="auth-back">
              <ArrowLeft size={16} aria-hidden /> Back
            </Link>
          </ButtonLink>
        )}
        <p className="auth-eyebrow">
          {admin
            ? "Platform administration"
            : registration
              ? "Business account"
              : "Welcome back"}
        </p>
        <h1>
          {admin
            ? "Admin login"
            : registration
              ? "Create a business account"
              : "Sign in to VOXORA"}
        </h1>
        <p className="muted">
          {admin
            ? "Sign in to the VOXORA Platform Admin Dashboard."
            : registration
              ? "Create your business and its owner account."
              : "Access your business or platform workspace."}
        </p>
        {!registration && (reason === "expired" || reason === "revoked") && (
          <p className="auth-notice" role="status">
            Your session ended. Sign in again to continue.
          </p>
        )}
        <form
          noValidate
          onSubmit={(event) => {
            void handleSubmit(submit)(event);
          }}
          className="auth-form"
          aria-busy={busy}
        >
          {registration && (
            <div className="auth-field">
              <Label htmlFor="business_name">Business name</Label>
              <Input
                id="business_name"
                required
                autoComplete="organization"
                aria-invalid={Boolean(errors.business_name)}
                aria-describedby={
                  errors.business_name ? "business-name-error" : undefined
                }
                {...register("business_name")}
              />
              <FieldErrorMessage
                id="business-name-error"
                error={errors.business_name}
              />
            </div>
          )}
          <div className="auth-field">
            <Label htmlFor="email">Email address</Label>
            <Input
              id="email"
              required
              type="email"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={Boolean(errors.email)}
              aria-describedby={errors.email ? "email-error" : undefined}
              {...register("email")}
            />
            <FieldErrorMessage id="email-error" error={errors.email} />
          </div>
          <div className={registration ? "auth-fields-pair" : undefined}>
            {passwordField("password")}
            {registration && passwordField("confirmation")}
          </div>
          {registration && (
            <div className="auth-fields-pair">
              <div className="auth-field">
                <Label htmlFor="industry">
                  Industry <span className="muted">(optional)</span>
                </Label>
                <Input
                  id="industry"
                  list="industry-options"
                  placeholder="General"
                  {...register("industry")}
                />
                <datalist id="industry-options">
                  {industries.map((item) => (
                    <option key={item} value={item} />
                  ))}
                </datalist>
              </div>
              <div className="auth-field">
                <Label htmlFor="timezone">Business timezone</Label>
                <Input
                  id="timezone"
                  required
                  list="timezone-options"
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={Boolean(errors.timezone)}
                  aria-describedby={
                    errors.timezone
                      ? "timezone-hint timezone-error"
                      : "timezone-hint"
                  }
                  {...register("timezone")}
                />
                <datalist id="timezone-options">
                  {timezones.map((item) => (
                    <option key={item} value={item} />
                  ))}
                </datalist>
                <p className="auth-hint" id="timezone-hint">
                  Type a city or an IANA timezone.
                </p>
                <FieldErrorMessage
                  id="timezone-error"
                  error={errors.timezone}
                />
              </div>
            </div>
          )}
          <Button type="submit" loading={busy} className="auth-submit">
            {registration ? "Create account" : "Sign in"}{" "}
            {!busy && <ArrowRight size={16} aria-hidden />}
          </Button>
        </form>
        {!admin && (
          <p className="auth-switch">
            {registration ? "Already have an account?" : "New to VOXORA?"}{" "}
            <Link
              to={registration ? "/login" : "/register"}
              state={{ returnTo: state?.returnTo }}
            >
              {registration ? "Sign in" : "Create a business account"}
            </Link>
          </p>
        )}
        {confirmLogout && (
          <ActionPopup
            close={closeLogout}
            popup={{
              tone: "success",
              title: "Logged out successfully!",
              description:
                reason === "signed-out-all"
                  ? "You have been securely signed out of your VOXORA account on all devices."
                  : "You have been securely signed out of your VOXORA account.",
              primary: { label: "Back to login" },
            }}
          />
        )}
        {!registration && (reason === "expired" || reason === "revoked") && (
          <ActionPopup
            close={closeLogout}
            popup={{
              tone: "warning",
              title: reason === "expired" ? "Session expired" : "Session ended",
              description: "Sign in again to access your workspace.",
              primary: { label: "Back to login" },
            }}
          />
        )}
      </div>
    </section>
  );
}
