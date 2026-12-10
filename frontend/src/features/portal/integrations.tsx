import {
  AudioLines,
  CalendarDays,
  ContactRound,
  Mail,
  MessageSquareText,
  Phone,
  Sparkles,
} from "lucide-react";
import { Badge, Card } from "@/components/ui/fields";
import { PortalHeading } from "./ui";
import { portalReads, usePortalQuery } from "./api";

const items = [
  {
    name: "Google Gemini",
    icon: Sparkles,
    supported: true,
    text: "The backend supports Gemini for receptionist text conversations. Live Gemini responses require a separately verified provider connection.",
  },
  {
    name: "Twilio",
    icon: Phone,
    supported: true,
    text: "Twilio delivers phone verification codes and routes inbound calls for explicitly mapped numbers when SIP is configured.",
  },
  {
    name: "LiveKit",
    icon: AudioLines,
    supported: true,
    text: "Receptionist Studio uses LiveKit for browser microphone and audio playback. The voice worker uses Deepgram for speech recognition and synthesis.",
  },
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
  const voice = usePortalQuery(
    "voice-capabilities",
    portalReads["voice-capabilities"],
  );
  return (
    <>
      <PortalHeading
        title="Integrations"
        summary="Provider capabilities and verification requirements for VOXORA."
      />
      <div className="integration-grid">
        {items.map((item) => {
          const supported = "supported" in item;
          const configured =
            item.name === "LiveKit"
              ? voice.data?.browser_configured
              : item.name === "Twilio"
                ? voice.data?.sip_configured
                : undefined;
          return (
            <Card key={item.name} className="portal-stack">
              <item.icon size={21} aria-hidden className="integration-icon" />
              <h2>{item.name}</h2>
              <div className="portal-inline">
                {supported ? (
                  <>
                    <Badge tone="info">Backend support</Badge>
                    {typeof configured === "boolean" && (
                      <Badge>
                        {configured
                          ? "Voice configured"
                          : "Voice not configured"}
                      </Badge>
                    )}
                    <Badge tone="warning">Live verification pending</Badge>
                  </>
                ) : (
                  <Badge>Planned</Badge>
                )}
              </div>
              <p className="muted portal-caption">{item.text}</p>
            </Card>
          );
        })}
      </div>
    </>
  );
}
