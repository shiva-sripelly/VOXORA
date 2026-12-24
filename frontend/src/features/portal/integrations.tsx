import {
  CalendarDays,
  ContactRound,
  Mail,
  MessageSquareText,
} from "lucide-react";
import { Badge, Card } from "@/components/ui/fields";
import { Load, PortalHeading } from "./ui";
import { usePortalQuery } from "./api";

const items = [
  {
    name: "Google Calendar",
    icon: CalendarDays,
    text: "External calendar synchronization is planned. The VOXORA appointment calendar uses business data from the VOXORA API.",
  },
  {
    name: "CRM integrations",
    icon: ContactRound,
    text: "Synchronization with external customer relationship systems is planned.",
  },
  {
    name: "Email notifications",
    icon: Mail,
    text: "Outbound email notifications are planned.",
  },
  {
    name: "SMS notifications",
    icon: MessageSquareText,
    text: "Appointment and follow-up notifications are planned. Business-phone OTP delivery is supported separately by the backend.",
  },
] as const;

export function Integrations() {
  const providers = usePortalQuery("providers", (api, signal) =>
    api.request<Record<string, { status: string; guidance: string }>>(
      "/integrations/readiness",
      { signal },
    ),
  );
  return (
    <>
      <PortalHeading
        title="Integrations"
        summary="Configuration and local health checks. External providers require separate live verification."
      />
      <Load queries={[providers]}>
        <div className="integration-grid">
          {Object.entries(providers.data ?? {}).map(([name, info]) => (
            <Card key={name} className="portal-stack">
              <h2>{name}</h2>
              <Badge tone={info.status === "available" ? "success" : "warning"}>
                {info.status.replaceAll("_", " ")}
              </Badge>
              <p className="muted portal-caption">{info.guidance}</p>
            </Card>
          ))}
          {items.map((item) => (
            <Card key={item.name} className="portal-stack">
              <item.icon aria-hidden />
              <h2>{item.name}</h2>
              <Badge>Planned</Badge>
              <p className="muted portal-caption">{item.text}</p>
            </Card>
          ))}
        </div>
      </Load>
    </>
  );
}
