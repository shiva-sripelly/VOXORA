import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import type { AxiosAdapter } from "axios";
import { describe, expect, it } from "vitest";
import { App } from "@/app/app";
import { createSession } from "@/features/session/session";
import { monthCells } from "@/features/portal/appointments";
import type { Business } from "@/features/portal/api";
import { businessDay, toDate } from "@/features/portal/ui";
import { OtpInput } from "@/features/portal/verification";
import { employee, jwt, owner, rejected, response } from "./auth-fixtures";

const business: Business = {
  id: 101,
  name: "Test business",
  industry: "general",
  timezone: "UTC",
  phone: "+14155550120",
  phone_verified: false,
  phone_verification_status: "unverified",
  receptionist_active: false,
  hours: {},
  holidays: [],
  policies: "",
  greeting: "Hello",
  receptionist_name: "Voice receptionist",
  fallback_phone: null,
  transcript_retention_days: 30,
};

async function open(path: string, adapter: AxiosAdapter, identity = owner) {
  const session = createSession((config) =>
    config.url === "/auth/me"
      ? Promise.resolve(response(config, identity))
      : adapter(config),
  );
  await session.establish(jwt());
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <App session={session} />
    </MemoryRouter>,
  );
  return () => {
    view.unmount();
    session.signOut();
  };
}

describe("business portal", () => {
  it("maps UTC appointments to business days and builds aligned month cells", () => {
    expect(
      businessDay("America/Los_Angeles", toDate("2026-12-11T01:30:00")),
    ).toBe("2026-12-10");
    expect(monthCells("2026-12").slice(0, 3)).toEqual([
      null,
      "2026-12-01",
      "2026-12-02",
    ]);
    expect(monthCells("2028-02").at(-1)).toBe("2028-02-29");
  });

  it("supports six named OTP fields, paste and keyboard navigation", async () => {
    function Fixture() {
      const [code, setCode] = useState(["", "", "", "", "", ""]);
      return <OtpInput code={code} onChange={setCode} />;
    }
    render(<Fixture />);
    const user = userEvent.setup();
    const first = screen.getByRole("textbox", { name: "Digit 1 of 6" });
    await user.click(first);
    await user.paste("123-456");
    expect(screen.getAllByRole("textbox")).toHaveLength(6);
    expect(first).toHaveValue("1");
    const last = screen.getByRole("textbox", { name: "Digit 6 of 6" });
    expect(last).toHaveValue("6");
    expect(last).toHaveFocus();
    await user.keyboard("{Backspace}{Backspace}");
    expect(screen.getByRole("textbox", { name: "Digit 5 of 6" })).toHaveFocus();
    expect(last).toHaveValue("");
  });

  it("uses the server's OTP, readiness and activation responses", async () => {
    let model = { ...business };
    let activationRequests = 0;
    const unmount = await open("/app/onboarding", async (config) => {
      switch (config.url) {
        case "/business":
          return response(config, model);
        case "/business/readiness":
          return response(config, {
            ready: model.phone_verified,
            missing: model.phone_verified ? [] : ["verified business phone"],
          });
        case "/business/phone/verification/request":
          expect(config.method).toBe("post");
          model = { ...model, phone_verification_status: "pending" };
          return response(config, {
            status: "pending",
            phone: model.phone,
            expires_at: new Date(Date.now() + 300_000).toISOString(),
          });
        case "/business/phone/verification/confirm":
          expect(JSON.parse(config.data)).toEqual({ code: "123456" });
          model = {
            ...model,
            phone_verified: true,
            phone_verification_status: "verified",
          };
          return response(config, { verified: true, phone: model.phone });
        case "/business/activate":
          activationRequests++;
          model = { ...model, receptionist_active: true };
          return response(config, { active: true });
        default:
          throw new Error("Unexpected URL in test");
      }
    });
    expect(await screen.findByText("verified business phone")).toBeVisible();
    const activate = screen.getByRole("button", {
      name: "Activate receptionist",
    });
    expect(activate).toBeDisabled();
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "Send verification code" }),
    );
    await user.click(await screen.findByRole("button", { name: "Done" }));
    const first = await screen.findByRole("textbox", { name: "Digit 1 of 6" });
    await user.click(first);
    await user.paste("123456");
    await user.click(screen.getByRole("button", { name: "Verify phone" }));
    expect(await screen.findByText("Business phone verified.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(activationRequests).toBe(0);
    await user.click(activate);
    expect(await screen.findByText("Receptionist activated.")).toBeVisible();
    expect(activationRequests).toBe(1);
    expect(activate).toBeDisabled();
    unmount();
  });

  it("keeps employees out of owner-only onboarding and displays services without writes", async () => {
    const adapter: AxiosAdapter = async (config) => {
      expect(config.method).toBe("get");
      if (config.url === "/business") return response(config, business);
      if (config.url === "/business/services")
        return response(config, [
          { id: 1, name: "Consultation", duration_min: 30, price_cents: null },
        ]);
      throw new Error("Unexpected URL in test");
    };
    const close = await open("/app/services", adapter, employee);
    expect(await screen.findByText("Consultation")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Add service" }),
    ).not.toBeInTheDocument();
    close();
    const closeRestricted = await open("/app/onboarding", adapter, employee);
    expect(
      await screen.findByRole("heading", { name: "Access denied" }),
    ).toBeVisible();
    closeRestricted();
  });

  it("does not report a booking when the server rejects an occupied slot", async () => {
    const slot = {
      staff_id: 5,
      staff: "Test staff",
      start: "2099-12-10T12:00:00+00:00",
    };
    const close = await open("/app/appointments", async (config) => {
      switch (config.url) {
        case "/business":
          return response(config, business);
        case "/business/services":
          return response(config, [
            {
              id: 3,
              name: "Consultation",
              price_cents: null,
              duration_min: 30,
            },
          ]);
        case "/business/staff":
          return response(config, [
            { id: 5, name: "Test staff", available_for_transfer: false },
          ]);
        case "/appointments/availability":
          expect(config.params).toMatchObject({ service_id: 3 });
          return response(config, [slot]);
        case "/appointments":
          if (config.method === "get") return response(config, []);
          expect(JSON.parse(config.data)).toEqual({
            service_id: 3,
            staff_id: 5,
            start: slot.start,
            customer_name: "Test caller",
            customer_phone: "+14155550121",
          });
          throw rejected(config, 409, { detail: "Slot no longer available" });
        default:
          throw new Error("Unexpected URL in test");
      }
    });
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Book appointment" }),
    );
    const dialog = screen.getByRole("dialog");
    await user.selectOptions(
      await within(dialog).findByLabelText("Available time"),
      "5|" + slot.start,
    );
    await user.type(
      within(dialog).getByLabelText("Customer name"),
      "Test caller",
    );
    await user.type(
      within(dialog).getByLabelText("Customer phone"),
      "+14155550121",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Confirm booking" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "That time is no longer available",
    );
    expect(screen.queryByText("Appointment booked.")).not.toBeInTheDocument();
    close();
  });
});
