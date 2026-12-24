import { useRef, useState } from "react";
import { BookOpenText, FileUp, Search } from "lucide-react";
import { Badge, Button, Input } from "@/components/ui/fields";
import { Dialog } from "@/components/ui/overlays";
import {
  portalReads,
  usePortalMutation,
  usePortalQuery,
  useTenantSession,
} from "@/features/portal/api";
import type { KnowledgeDoc } from "@/features/portal/api";
import { ManualKnowledgeEntry } from "@/features/portal/records";
import {
  Empty,
  Feedback,
  Load,
  Panel,
  PortalField,
  PortalHeading,
  Table,
} from "@/features/portal/ui";
import type { ApiClient } from "@/services/api/client";
import { ApiError } from "@/services/api/errors";
import { BackButton, useUnsavedChanges } from "@/routes/workspace-navigation";
import "./knowledge.css";

const formats = [".txt", ".md", ".csv", ".pdf", ".docx"];
const publicLimit = Number(import.meta.env.VITE_KNOWLEDGE_MAX_UPLOAD_BYTES);
const uploadLimit =
  Number.isSafeInteger(publicLimit) && publicLimit > 0
    ? publicLimit
    : undefined;

export function validateKnowledgeFile(file: File, max = uploadLimit) {
  if (
    !formats.some((extension) => file.name.toLowerCase().endsWith(extension))
  ) {
    return "Choose a TXT, Markdown (.md), CSV, PDF, or DOCX file.";
  }
  if (file.size === 0) return "This file is empty.";
  if (max !== undefined && file.size > max)
    return "This file exceeds the configured upload limit.";
}

type SearchHit = {
  chunk_id: number;
  score: number;
  source: string;
  text: string;
};
const refreshKeys = [
  "knowledge",
  "knowledge-search",
  "business",
  "readiness",
] as const;
const indexDocument = (api: ApiClient, id: number) =>
  api.request<{ ok: true }>(`/knowledge/docs/${id}/reindex`, {
    method: "POST",
  });
const deleteDocument = (api: ApiClient, id: number) =>
  api.request<void>(`/knowledge/docs/${id}`, { method: "DELETE" });
function uploadDocument(
  api: ApiClient,
  input: { file: File; progress: (value: number | undefined) => void },
) {
  const body = new FormData();
  body.append("file", input.file);
  return api.request<{ id: number; chunks: number }, FormData>(
    "/knowledge/upload",
    {
      method: "POST",
      data: body,
      timeout: 60_000,
      onUploadProgress: (event) =>
        input.progress(
          event.total
            ? Math.min(100, Math.round((event.loaded / event.total) * 100))
            : undefined,
        ),
    },
  );
}

function UploadBox({ limit = uploadLimit }: { limit?: number }) {
  const [file, setFile] = useState<File>();
  useUnsavedChanges(Boolean(file));
  const [error, setError] = useState<string>();
  const [progress, setProgress] = useState<number>();
  const [dragging, setDragging] = useState(false);
  const upload = usePortalMutation(uploadDocument, refreshKeys);
  const input = useRef<HTMLInputElement>(null);
  const locked = useRef(false);

  function choose(files: FileList | null) {
    if (!files?.length || locked.current) return;
    upload.reset();
    const first = files[0];
    const issue =
      files.length > 1
        ? "Choose one document at a time."
        : first && validateKnowledgeFile(first, limit);
    setFile(issue ? undefined : first);
    setError(issue);
    if (input.current) input.current.value = "";
  }

  async function submit() {
    if (!file || locked.current) return;
    setProgress(undefined);
    locked.current = true;
    try {
      await upload.mutateAsync({ file, progress: setProgress });
      setFile(undefined);
    } catch {
      // An unconfirmed upload should be checked in the document list before repeating it.
    } finally {
      locked.current = false;
    }
  }

  return (
    <Panel title="Upload a document">
      <div className="portal-stack">
        <label
          className={`upload-drop${dragging ? " upload-drop--active" : ""}`}
          onDragOver={(event) => {
            event.preventDefault();
            if (!locked.current) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            choose(event.dataTransfer.files);
          }}
        >
          <input
            className="upload-input"
            type="file"
            ref={input}
            accept={formats.join(",")}
            disabled={upload.isPending}
            onChange={(event) => choose(event.target.files)}
          />
          <FileUp size={22} aria-hidden />
          <strong>Choose a document or drop it here</strong>
          <span>
            TXT, Markdown, CSV, PDF, DOCX
            {limit ? ` · up to ${limit.toLocaleString()} bytes` : ""}
          </span>
        </label>
        {file && (
          <p className="muted portal-caption">
            {file.name} · {file.size.toLocaleString()} bytes
          </p>
        )}
        {upload.isPending && (
          <div className="portal-stack">
            <p role="status">
              {progress === 100
                ? "Processing document…"
                : progress === undefined
                  ? "Uploading and processing…"
                  : `Uploading · ${progress}%`}
            </p>
            {progress !== undefined && progress < 100 && (
              <progress
                className="portal-progress"
                aria-label="Upload progress"
                value={progress}
                max={100}
              />
            )}
          </div>
        )}
        <div className="form-actions">
          <BackButton />
          <Button
            onClick={() => void submit()}
            loading={upload.isPending}
            disabled={!file}
          >
            Upload document
          </Button>
        </div>
        <Feedback
          saved
          error={error ? new ApiError("unexpected", error) : upload.error}
          success={
            upload.isSuccess ? "Document uploaded and processed." : undefined
          }
        />
      </div>
    </Panel>
  );
}

function KnowledgeSearch() {
  const [value, setValue] = useState("");
  const [term, setTerm] = useState("");
  const results = usePortalQuery(
    "knowledge-search",
    (api, signal) =>
      api.request<SearchHit[]>("/knowledge/search", {
        params: { q: term },
        signal,
      }),
    [term],
    Boolean(term),
  );
  return (
    <Panel
      title="Search the knowledge base"
      summary="Search indexed excerpts from your business documents."
    >
      <form
        className="portal-inline knowledge-search"
        onSubmit={(event) => {
          event.preventDefault();
          const next = value.trim();
          if (next === term && next) void results.refetch();
          else setTerm(next);
        }}
      >
        <PortalField label="Search text">
          <Input
            value={value}
            type="search"
            maxLength={1000}
            placeholder="Search for a business policy or detail"
            onChange={(event) => setValue(event.target.value)}
          />
        </PortalField>
        <Button
          type="submit"
          variant="secondary"
          disabled={!term && !value.trim()}
        >
          <Search size={16} aria-hidden /> Search
        </Button>
      </form>
      {term && (
        <Load queries={[results]}>
          {results.data?.length ? (
            <ul className="knowledge-hits">
              {results.data.map((hit) => (
                <li key={hit.chunk_id}>
                  <strong>{hit.source}</strong>
                  <p>{hit.text}</p>
                </li>
              ))}
            </ul>
          ) : (
            <Empty label="No matching excerpts" />
          )}
        </Load>
      )}
    </Panel>
  );
}

function Documents() {
  const list = usePortalQuery("knowledge", portalReads.knowledge);
  const { owner } = useTenantSession();
  const reindex = usePortalMutation(indexDocument, refreshKeys);
  const remove = usePortalMutation(deleteDocument, refreshKeys);
  const [selected, setSelected] = useState<KnowledgeDoc>();
  const [notice, setNotice] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const locked = useRef(false);

  async function perform(kind: "reindex" | "delete", id: number) {
    if (!owner || locked.current) return;
    locked.current = true;
    setNotice("");
    reindex.reset();
    remove.reset();
    try {
      if (kind === "reindex") {
        await reindex.mutateAsync(id);
        setNotice("Document reindexed.");
      } else {
        await remove.mutateAsync(id);
        setSelected(undefined);
        setNotice("Document deleted.");
      }
    } catch {
      // Display the standardized API error from the active mutation.
    } finally {
      locked.current = false;
    }
  }

  const busy = reindex.isPending || remove.isPending;
  return (
    <Panel title="Documents">
      <div className="portal-stack">
        <Load queries={[list]}>
          {list.data?.length ? (
            <Table
              label="Knowledge items"
              columns={[
                "Title",
                "Source",
                "Version",
                "Chunks",
                "Index status",
                ...(owner ? ["Actions"] : []),
              ]}
              rows={list.data.map((doc) => ({
                key: doc.id,
                cells: [
                  doc.title,
                  <Badge>{doc.source}</Badge>,
                  doc.version,
                  doc.chunks,
                  doc.index_status === "ready"
                    ? "Ready"
                    : doc.index_status === "needs_reindex"
                      ? "Needs reindex"
                      : "Unavailable",
                  ...(owner
                    ? [
                        <div className="portal-inline portal-table-actions">
                          <Button
                            variant="ghost"
                            loading={
                              reindex.isPending && reindex.variables === doc.id
                            }
                            disabled={busy}
                            onClick={() => void perform("reindex", doc.id)}
                          >
                            Reindex
                          </Button>
                          <Button
                            variant="ghost"
                            disabled={busy}
                            onClick={(event) => {
                              trigger.current = event.currentTarget;
                              remove.reset();
                              setSelected(doc);
                            }}
                          >
                            Delete
                          </Button>
                        </div>,
                      ]
                    : []),
                ],
              }))}
            />
          ) : (
            <Empty
              label="No knowledge items found"
              detail={
                owner ? "Upload a document or add reference text." : undefined
              }
            />
          )}
        </Load>
        <Feedback success={notice || undefined} error={reindex.error} />
      </div>
      {owner && (
        <Dialog
          open={Boolean(selected)}
          onOpenChange={(open) => {
            if (!open && !locked.current) setSelected(undefined);
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            (trigger.current?.isConnected
              ? trigger.current
              : document.getElementById("main-content")
            )?.focus();
          }}
          title="Delete knowledge document?"
          description="This removes the document and its indexed text from this business."
          tone="error"
          dismissible={!busy}
        >
          {selected && (
            <div className="portal-stack knowledge-delete">
              <strong>{selected.title}</strong>
              <Feedback inline error={remove.error} />
              <div className="portal-inline portal-actions">
                <Button
                  variant="secondary"
                  data-safe-action
                  disabled={busy}
                  onClick={() => setSelected(undefined)}
                >
                  Keep document
                </Button>
                <Button
                  className="popup-danger"
                  loading={remove.isPending}
                  onClick={() => void perform("delete", selected.id)}
                >
                  Delete document
                </Button>
              </div>
            </div>
          )}
        </Dialog>
      )}
    </Panel>
  );
}

export function Knowledge() {
  const { owner } = useTenantSession();
  const retrieval = usePortalQuery(
    "knowledge-retrieval",
    portalReads["knowledge-retrieval"],
  );
  const engines: Record<string, string> = {
    semantic: "Semantic retrieval",
    lexical: "Lexical retrieval",
  };
  const engine = retrieval.data?.engine;
  return (
    <>
      <PortalHeading
        title="Business knowledge"
        summary="Manage the documents and reference text available to your receptionist."
      >
        <Badge tone="info">
          <BookOpenText size={14} aria-hidden />
          {engine && Object.hasOwn(engines, engine)
            ? engines[engine]
            : retrieval.isPending
              ? "Loading retrieval status"
              : "Retrieval status unavailable"}
        </Badge>
      </PortalHeading>
      <Documents />
      <KnowledgeSearch />
      {owner && (
        <div className="portal-grid portal-grid--records">
          <UploadBox limit={retrieval.data?.max_upload_bytes} />
          <ManualKnowledgeEntry />
        </div>
      )}
    </>
  );
}
