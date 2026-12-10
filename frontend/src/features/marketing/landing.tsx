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
  Layers3,
  MessageSquareText,
  Phone,
  Scissors,
  Settings2,
  ShieldCheck,
  Stethoscope,
  UserRound,
  Workflow,
} from "lucide-react";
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
    UserRound,
    "Create a business account",
    "Register a business and its owner account.",
  ],
  [
    Settings2,
    "Configure your receptionist",
    "Set a greeting and define how your business operates.",
  ],
  [
    Layers3,
    "Add knowledge and services",
    "Provide business documents and appointment details.",
  ],
  [
    MessageSquareText,
    "Test a conversation",
    "Review responses in the text-based simulator.",
  ],
  [
    ShieldCheck,
    "Check activation readiness",
    "See which business setup requirements are complete.",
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
    "Live conversational phone answering and human call transfer are planned. The current receptionist experience runs through text-based sessions.",
  ],
  [
    "How is business information separated?",
    "The server derives business access from the authenticated account and scopes tenant data accordingly. Platform administration uses separate authorization.",
  ],
] as const;

function StudioPreview() {
  const bars = [
    9, 15, 25, 39, 19, 33, 48, 29, 57, 37, 17, 27, 47, 31, 12, 30, 44, 19, 28,
    10, 17, 8,
  ];
  return (
    <figure
      className="studio-preview"
      aria-label="Illustrative Receptionist Studio preview"
    >
      <div className="studio-top">
        <span>
          <Workflow size={17} aria-hidden /> Receptionist Studio
        </span>
        <span className="studio-label">Illustrative preview</span>
      </div>
      <div className="studio-preview-body">
        <div className="studio-signal" aria-hidden="true">
          <svg viewBox="0 0 260 80" width="260" height="80">
            <path d="M0 40H260" />
            {bars.map((height, index) => (
              <line
                key={index}
                x1={index * 10.5 + 19}
                x2={index * 10.5 + 19}
                y1={40 - height / 2}
                y2={40 + height / 2}
              />
            ))}
          </svg>
        </div>
        <div className="studio-caption">
          <AudioLines size={14} aria-hidden /> Text conversation preview
        </div>
        <div className="sample-turn">
          <span>Example caller</span>
          <p>Can I ask about an appointment?</p>
        </div>
        <div className="sample-turn sample-turn--reply">
          <span>Example receptionist</span>
          <p>Of course. Which service are you interested in?</p>
        </div>
      </div>
    </figure>
  );
}

export function HomeScreen() {
  return (
    <>
      <section className="marketing-hero">
        <div className="page-container hero-grid">
          <div className="hero-content">
            <p className="marketing-kicker">
              <AudioLines size={16} aria-hidden /> AI receptionist for business
            </p>
            <h1>
              Every Call. <span>Intelligently Handled.</span>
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
          <StudioPreview />
        </div>
      </section>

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
            <article key={title}>
              <Icon aria-hidden />
              <h3>{title}</h3>
              <p>{description}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="marketing-tinted" id="how-it-works" tabIndex={-1}>
        <div className="page-container marketing-section">
          <p className="marketing-kicker">How it works</p>
          <h2>From business setup to a test conversation.</h2>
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
    </>
  );
}
