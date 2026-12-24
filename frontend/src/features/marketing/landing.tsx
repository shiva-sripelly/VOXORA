import {
  ArrowDown,
  ArrowRight,
  AudioLines,
  BookOpenText,
  BriefcaseBusiness,
  Building2,
  CalendarDays,
  CarFront,
  ChevronDown,
  ClipboardList,
  Coffee,
  ContactRound,
  Database,
  House,
  KeyRound,
  MessageSquareText,
  Phone,
  Scissors,
  Settings2,
  ShieldCheck,
  Stethoscope,
  Pause,
  Play,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { NeuralCanvas } from "@/components/visual/NeuralCanvas";
import { VoiceSignalVortex } from "@/components/visual/VoiceSignalVortex";
import { Reveal, useReducedMotion } from "@/components/visual/motion";
import { Accordion } from "radix-ui";
import { Link } from "react-router";
import { ButtonLink } from "@/components/ui/fields";
import "./marketing.css";

const capabilities = [
  [
    MessageSquareText,
    "Receptionist conversations",
    "Test multi-turn, text-based conversations with an AI receptionist configured for your business.",
  ],
  [
    BookOpenText,
    "Business knowledge",
    "Provide documents or written answers so the receptionist can reference your business information.",
  ],
  [
    CalendarDays,
    "Appointment scheduling",
    "Work with availability based on your services, staff, and business hours.",
  ],
  [
    ContactRound,
    "Customer and lead capture",
    "Record caller details, messages, and requests for follow-up.",
  ],
  [
    ClipboardList,
    "Conversation history",
    "Review saved test transcripts and see what callers asked.",
  ],
  [
    Building2,
    "Business management",
    "Keep business data separated, with workspace access based on account roles.",
  ],
] as const;

const steps = [
  [
    Phone,
    "Incoming call",
    "A customer calls a number mapped to your business.",
  ],
  [
    AudioLines,
    "Listen",
    "Your receptionist greets the caller and receives their request.",
  ],
  [
    MessageSquareText,
    "Understand",
    "The AI identifies the intent and asks for missing details.",
  ],
  [
    BookOpenText,
    "Look up",
    "It checks your business knowledge or available time slots.",
  ],
  [
    CalendarDays,
    "Act",
    "It answers a question, takes a message or books a confirmed slot.",
  ],
  [
    ClipboardList,
    "Record",
    "Your team can review the transcript and resulting records.",
  ],
] as const;

const showcases = [
  [
    Settings2,
    "Receptionist configuration",
    "Define the greeting and the business details your receptionist should use.",
    ["Greeting", "Business policies", "Operating hours"],
  ],
  [
    MessageSquareText,
    "Text-based testing",
    "Explore how the receptionist handles a question across multiple turns.",
    ["Caller message", "Receptionist reply", "Conversation transcript"],
  ],
  [
    CalendarDays,
    "Appointment management",
    "Use available service and staff times to make or adjust a booking.",
    ["Service", "Staff member", "Available time"],
  ],
  [
    BookOpenText,
    "Business knowledge",
    "Supply and maintain reference material the receptionist can retrieve.",
    ["Business documents", "Written answers", "Lexical retrieval"],
  ],
] as const;

const industries = [
  [
    Stethoscope,
    "Healthcare & dental",
    "Share office hours and help callers request an appointment.",
  ],
  [
    Scissors,
    "Salons & spas",
    "Answer service questions and guide clients to available times.",
  ],
  [
    House,
    "Real estate",
    "Capture property inquiries and collect viewing requests.",
  ],
  [
    BriefcaseBusiness,
    "Professional services",
    "Gather consultation requests and route follow-up details to your team.",
  ],
  [
    Coffee,
    "Hospitality",
    "Answer common questions about amenities, policies, and hours.",
  ],
  [
    CarFront,
    "Automotive services",
    "Capture service inquiries and help coordinate workshop bookings.",
  ],
] as const;

const security = [
  [
    Database,
    "Business-scoped data",
    "The API scopes business records to the business associated with the signed-in account.",
  ],
  [
    KeyRound,
    "Authenticated access",
    "Workspace access requires a verified server session.",
  ],
  [
    ShieldCheck,
    "Role-based permissions",
    "Business owners, employees, and platform administrators have distinct access.",
  ],
  [
    Phone,
    "Phone verification support",
    "The backend supports SMS verification when Twilio delivery is configured.",
  ],
] as const;

const faqs = [
  [
    "What is VOXORA?",
    "VOXORA is an AI receptionist platform designed around a business’s knowledge, appointments, and customer inquiries.",
  ],
  [
    "How does the AI receptionist work?",
    "The backend uses your business configuration, searches supplied content, and can check availability or record messages during text conversations.",
  ],
  [
    "Can VOXORA manage appointments?",
    "Yes. The business workspace supports checking availability, booking, rescheduling, and cancellation.",
  ],
  [
    "Can I provide my business documents?",
    "The knowledge base accepts plain text, Markdown, CSV, PDF, and DOCX files with extractable text.",
  ],
  [
    "Can I test my receptionist?",
    "Yes. Receptionist Studio supports text-based simulations with saved conversation history.",
  ],
  [
    "Does VOXORA currently support live AI phone calls?",
    "Live conversational phone answering requires configured Twilio SIP, LiveKit and speech services. Human transfer also requires approved destinations. Browser voice testing requires a configured voice service. Live provider verification is pending.",
  ],
  [
    "How is business information separated?",
    "The server derives business access from the authenticated account and scopes tenant data accordingly. Platform administration uses separate authorization.",
  ],
] as const;

const demo = [
  ["Incoming call", "A customer calls to book a visit.", 0.45],
  ["Listening", "Is there an opening tomorrow morning?", 0.85],
  ["Processing", "Checking the team’s availability…", 0.24],
  ["Responding", "There’s a slot at 10. Shall I book it?", 1],
  ["Listening", "Yes, please.", 0.78],
  ["Confirmed", "Your visit is booked for tomorrow at 10.", 0.55],
] as const;

function StudioPreview({
  paused,
  setPaused,
  reduced,
}: {
  reduced: boolean;
  paused: boolean;
  setPaused: (value: boolean) => void;
}) {
  const [step, setStep] = useState(0);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (paused) return;
    let visible = !window.IntersectionObserver;
    let timer: number | undefined;
    const sync = () => {
      window.clearInterval(timer);
      if (visible && !document.hidden)
        timer = window.setInterval(
          () => setStep((i) => (i + 1) % demo.length),
          4000,
        );
    };
    const observer = window.IntersectionObserver
      ? new IntersectionObserver(([entry]) => {
          visible = !!entry?.isIntersecting;
          sync();
        })
      : undefined;
    observer?.observe(ref.current!);
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      observer?.disconnect();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [paused]);
  const [state, message, level] = demo[step]!;
  return (
    <figure
      ref={ref}
      className="studio-preview"
      aria-label="Illustrative Receptionist Studio preview"
    >
      <VoiceSignalVortex paused={paused} level={level} />
      <figcaption>
        <div>
          <span className="demo-label">
            Illustrative preview <span aria-hidden>·</span> {state}
          </span>
          <p>{message}</p>
        </div>
        {!reduced && (
          <button
            type="button"
            aria-label={paused ? "Play animation" : "Pause animation"}
            className="icon-button"
            onClick={() => setPaused(!paused)}
          >
            {paused ? (
              <Play aria-hidden size={16} />
            ) : (
              <Pause aria-hidden size={16} />
            )}
          </button>
        )}
      </figcaption>
    </figure>
  );
}

function lightCard(event: React.PointerEvent<HTMLElement>) {
  if (
    event.pointerType !== "mouse" ||
    !window.matchMedia(
      "(hover:hover) and (pointer:fine) and (prefers-reduced-motion:no-preference)",
    ).matches
  )
    return;
  const card = event.currentTarget;
  const rect = card.getBoundingClientRect();
  card.style.setProperty(
    "--x",
    ((event.clientX - rect.left) / rect.width) * 100 + "%",
  );
  card.style.setProperty(
    "--y",
    ((event.clientY - rect.top) / rect.height) * 100 + "%",
  );
}

export function HomeScreen() {
  const reduced = useReducedMotion();
  const [paused, setPaused] = useState(false);
  const still = reduced || paused;
  return (
    <div className="marketing-home" data-paused={still}>
      <section className="marketing-hero" data-paused={still}>
        <NeuralCanvas paused={still} />
        <div className="page-container hero-grid">
          <div className="hero-content">
            <p className="marketing-kicker">
              <AudioLines size={16} aria-hidden /> AI receptionist for business
            </p>
            <h1>
              <span>Every Call.</span> <span>Intelligently Handled.</span>
            </h1>
            <p className="hero-description">
              Build an AI receptionist that understands your business, answers
              questions, and helps manage appointments.
            </p>
            <div className="hero-actions">
              <ButtonLink>
                <Link to="/register">
                  Get Started <ArrowRight size={17} aria-hidden />
                </Link>
              </ButtonLink>
              <a href="#product" className="hero-text-action">
                Explore VOXORA <ArrowDown size={16} aria-hidden />
              </a>
            </div>
          </div>
          <StudioPreview
            paused={still}
            setPaused={setPaused}
            reduced={reduced}
          />
        </div>
      </section>

      <Reveal enabled={!still}>
        <section
          className="page-container marketing-section"
          id="product"
          tabIndex={-1}
        >
          <p className="marketing-kicker">Product</p>
          <h2>Business knowledge, ready for the next conversation.</h2>
          <p className="section-intro">
            Manage business information, appointments, and receptionist tests in
            the VOXORA workspace.
          </p>
          <div className="capability-grid">
            {capabilities.map(([Icon, title, description]) => (
              <article key={title} onPointerMove={lightCard}>
                <Icon aria-hidden />
                <h3>{title}</h3>
                <p>{description}</p>
              </article>
            ))}
          </div>
        </section>
      </Reveal>

      <Reveal enabled={!still}>
        <section className="marketing-tinted" id="how-it-works" tabIndex={-1}>
          <div className="page-container marketing-section">
            <p className="marketing-kicker">How it works</p>
            <h2>From the first ring to a recorded result.</h2>
            <p className="section-intro">
              Example workflow with configured phone and voice services. Live
              provider verification is pending.
            </p>
            <ol className="workflow-list">
              {steps.map(([Icon, title, detail], index) => (
                <li key={title}>
                  <div className="workflow-node">
                    <Icon size={21} aria-hidden />
                    <span aria-hidden="true">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                  </div>
                  <h3>{title}</h3>
                  <p>{detail}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>
      </Reveal>

      <Reveal enabled={!still}>
        <section className="page-container marketing-section showcase-section">
          <div className="showcase-heading">
            <div>
              <p className="marketing-kicker">Workspace preview</p>
              <h2>See how the pieces fit together.</h2>
            </div>
            <p className="section-intro">
              Illustrative previews of the business workspace.
            </p>
          </div>
          <div className="showcase-grid">
            {showcases.map(([Icon, title, description, rows], index) => (
              <article key={title} className="showcase-item">
                <div
                  className={`showcase-mock showcase-mock--${index}`}
                  aria-hidden="true"
                >
                  <span className="showcase-icon">
                    <Icon size={21} />
                  </span>
                  <div>
                    {rows.map((row, index) => (
                      <span
                        key={row}
                        className={`showcase-row showcase-row--${index}`}
                      >
                        {row}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="showcase-copy">
                  <h3>{title}</h3>
                  <p>{description}</p>
                </div>
              </article>
            ))}
          </div>
        </section>
      </Reveal>

      <Reveal enabled={!still}>
        <section className="marketing-tinted" id="use-cases" tabIndex={-1}>
          <div className="page-container marketing-section industry-section">
            <div>
              <p className="marketing-kicker">Use cases</p>
              <h2>Built around the questions your business gets.</h2>
              <p className="section-intro">
                Examples of where a configured receptionist could help.
              </p>
            </div>
            <div className="industry-grid">
              {industries.map(([Icon, title, description]) => (
                <article key={title}>
                  <Icon size={19} aria-hidden />
                  <div>
                    <h3>{title}</h3>
                    <p>{description}</p>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>
      </Reveal>

      <Reveal enabled={!still}>
        <section className="page-container marketing-section">
          <div className="security-panel">
            <div>
              <p className="marketing-kicker">Business management</p>
              <h2>Clear boundaries for every workspace.</h2>
            </div>
            <div className="security-grid">
              {security.map(([Icon, title, description]) => (
                <article key={title}>
                  <Icon size={19} aria-hidden />
                  <h3>{title}</h3>
                  <p>{description}</p>
                </article>
              ))}
            </div>
          </div>
        </section>
      </Reveal>

      <Reveal enabled={!still}>
        <section
          className="page-container marketing-section faq-section"
          id="faq"
          tabIndex={-1}
        >
          <div>
            <p className="marketing-kicker">FAQ</p>
            <h2>Frequently asked questions</h2>
          </div>
          <Accordion.Root type="multiple" className="faq-list">
            {faqs.map(([question, answer], index) => (
              <Accordion.Item
                key={question}
                value={`faq-${index}`}
                className="faq-item"
              >
                <Accordion.Header asChild>
                  <h3>
                    <Accordion.Trigger className="faq-trigger">
                      {question}
                      <ChevronDown size={18} aria-hidden />
                    </Accordion.Trigger>
                  </h3>
                </Accordion.Header>
                <Accordion.Content className="faq-answer">
                  <p>{answer}</p>
                </Accordion.Content>
              </Accordion.Item>
            ))}
          </Accordion.Root>
        </section>
      </Reveal>

      <Reveal enabled={!still}>
        <section className="marketing-cta">
          <div className="page-container marketing-cta-inner">
            <div>
              <h2>Start with your business.</h2>
              <p>Create an owner account for your VOXORA workspace.</p>
            </div>
            <ButtonLink>
              <Link to="/register">
                Get Started <ArrowRight size={17} aria-hidden />
              </Link>
            </ButtonLink>
          </div>
        </section>
      </Reveal>
    </div>
  );
}
