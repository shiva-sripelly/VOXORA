import {
  Label as LabelPrimitive,
  Select as SelectPrimitive,
  Separator as SeparatorPrimitive,
  Slot,
} from "radix-ui";
import { Check, ChevronDown, LoaderCircle } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import type { FieldError } from "react-hook-form";

type ButtonProps = ComponentProps<"button"> & {
  variant?: "primary" | "secondary" | "ghost";
  loading?: boolean;
};

export function Button({
  variant = "primary",
  loading,
  disabled,
  children,
  className = "",
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading}
      className={`button button--${variant} ${className}`}
    >
      {loading && <Spinner />}
      {children}
    </button>
  );
}

export function ButtonLink({
  children,
  variant = "primary",
}: {
  children: ReactNode;
  variant?: ButtonProps["variant"];
}) {
  return (
    <Slot.Root className={`button button--${variant}`}>{children}</Slot.Root>
  );
}

export function Input({ className = "", ...props }: ComponentProps<"input">) {
  return <input {...props} className={`field ${className}`} />;
}

export function Textarea({
  className = "",
  ...props
}: ComponentProps<"textarea">) {
  return (
    <textarea {...props} className={`field field--textarea ${className}`} />
  );
}

export function Label({
  className = "",
  ...props
}: ComponentProps<typeof LabelPrimitive.Root>) {
  return <LabelPrimitive.Root {...props} className={`label ${className}`} />;
}

export function FieldErrorMessage({
  id,
  error,
}: {
  id: string;
  error?: FieldError;
}) {
  return error?.message ? (
    <p id={id} className="field-error">
      {error.message}
    </p>
  ) : null;
}

type SelectProps = ComponentProps<typeof SelectPrimitive.Root> & {
  id?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
  placeholder?: string;
  options: readonly { value: string; label: string; disabled?: boolean }[];
};

export function Select({
  id,
  "aria-label": label,
  "aria-labelledby": labelledBy,
  "aria-describedby": describedBy,
  "aria-invalid": invalid,
  placeholder,
  options,
  ...props
}: SelectProps) {
  return (
    <SelectPrimitive.Root {...props}>
      <SelectPrimitive.Trigger
        id={id}
        className="field select-trigger"
        aria-label={label}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        aria-invalid={invalid}
      >
        <SelectPrimitive.Value placeholder={placeholder} />
        <SelectPrimitive.Icon asChild>
          <ChevronDown size={16} aria-hidden />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          className="popover"
          position="popper"
          sideOffset={6}
        >
          <SelectPrimitive.Viewport>
            {options.map(({ value, label: text, disabled }) => (
              <SelectPrimitive.Item
                className="menu-item"
                key={value}
                value={value}
                disabled={disabled}
              >
                <SelectPrimitive.ItemText>{text}</SelectPrimitive.ItemText>
                <SelectPrimitive.ItemIndicator>
                  <Check size={15} aria-hidden />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}

export function Card({ className = "", ...props }: ComponentProps<"div">) {
  return <div {...props} className={`card ${className}`} />;
}

export function Badge({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: "neutral" | "success" | "warning" | "error" | "info";
}) {
  return <span className={`badge badge--${tone}`}>{children}</span>;
}

export function Separator() {
  return <SeparatorPrimitive.Root className="separator" />;
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div aria-hidden className={`skeleton ${className}`} />;
}

export function Spinner() {
  return <LoaderCircle className="spinner" size={16} aria-hidden />;
}
