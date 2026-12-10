import {
  Dialog as DialogPrimitive,
  DropdownMenu,
  Toast as ToastPrimitive,
  Tooltip as TooltipPrimitive,
} from "radix-ui";
import { X } from "lucide-react";
import type { ComponentProps, ReactElement, ReactNode } from "react";

export function Dialog({
  trigger,
  title,
  description,
  children,
  onCloseAutoFocus,
  ...props
}: ComponentProps<typeof DialogPrimitive.Root> & {
  trigger?: ReactElement;
  title: string;
  description: string;
  onCloseAutoFocus?: ComponentProps<
    typeof DialogPrimitive.Content
  >["onCloseAutoFocus"];
}) {
  return (
    <DialogPrimitive.Root {...props}>
      {trigger && (
        <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger>
      )}
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="dialog-backdrop" />
        <DialogPrimitive.Content
          className="dialog-content"
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <DialogPrimitive.Title className="dialog-title">
            {title}
          </DialogPrimitive.Title>
          <DialogPrimitive.Description className="muted">
            {description}
          </DialogPrimitive.Description>
          <DialogPrimitive.Close
            className="icon-button overlay-close"
            aria-label="Close dialog"
          >
            <X size={18} aria-hidden />
          </DialogPrimitive.Close>
          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export function Dropdown({
  trigger,
  children,
}: {
  trigger: ReactElement;
  children: ReactNode;
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={8} className="popover">
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export const DropdownRadioGroup = DropdownMenu.RadioGroup;
export const DropdownItem = DropdownMenu.Item;
export const DropdownRadioItem = DropdownMenu.RadioItem;
export const DropdownItemIndicator = DropdownMenu.ItemIndicator;

export function Tooltip({
  children,
  label,
}: {
  children: ReactElement;
  label: string;
}) {
  return (
    <TooltipPrimitive.Root>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content className="tooltip" sideOffset={6}>
          {label}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}

export function OverlayProviders({ children }: { children: ReactNode }) {
  return (
    <TooltipPrimitive.Provider delayDuration={250}>
      <ToastPrimitive.Provider>
        {children}
        <ToastPrimitive.Viewport
          className="toast-viewport"
          label="Notifications"
        />
      </ToastPrimitive.Provider>
    </TooltipPrimitive.Provider>
  );
}

export function Toast({
  title,
  description,
  tone = "info",
  ...props
}: ComponentProps<typeof ToastPrimitive.Root> & {
  title: string;
  description?: string;
  tone?: "info" | "success" | "warning" | "error";
}) {
  return (
    <ToastPrimitive.Root {...props} className={`toast toast--${tone}`}>
      <ToastPrimitive.Title className="label">{title}</ToastPrimitive.Title>
      {description && (
        <ToastPrimitive.Description className="muted">
          {description}
        </ToastPrimitive.Description>
      )}
      <ToastPrimitive.Close
        aria-label="Dismiss notification"
        className="icon-button overlay-close"
      >
        <X size={16} aria-hidden />
      </ToastPrimitive.Close>
    </ToastPrimitive.Root>
  );
}
