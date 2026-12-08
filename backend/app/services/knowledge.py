"""Ingestion + retrieval. Embeddings are a LOCAL hashing-trick bag-of-words vector (no network).
It is a lexical approximation, NOT a neural embedding; replace `embed()` and the JSON column with
a provider + pgvector for production-quality semantic recall."""
import csv, hashlib, io, math, re
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import settings
from ..models import KnowledgeChunk, KnowledgeDoc

DIM = 512
STOP = set("a an the is are was were of to in on for and or do does you your we our i it at be can with how what when".split())
ALLOWED_EXT = {".txt", ".md", ".csv", ".pdf", ".docx"}


def _tok(t: str) -> list[str]:
    ws = [w for w in re.findall(r"[a-z0-9]+", t.lower()) if w not in STOP]
    return [w[:-1] if len(w) > 3 and w.endswith("s") else w for w in ws]


def embed(text: str) -> list[float]:
    v = [0.0] * DIM
    for w in _tok(text):
        h = int(hashlib.md5(w.encode()).hexdigest(), 16)
        v[h % DIM] += 1.0
    n = math.sqrt(sum(x * x for x in v)) or 1.0
    return [x / n for x in v]


def chunk(text: str, size: int = 90, overlap: int = 15) -> list[str]:
    paras = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]
    out = []
    for p in paras:
        words = p.split()
        i = 0
        while i < len(words):
            out.append(" ".join(words[i:i + size]))
            if i + size >= len(words):
                break
            i += size - overlap
    return out


def extract_text(filename: str, data: bytes) -> str:
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_EXT:
        raise ValueError(f"Unsupported file type {ext}")
    if len(data) > settings.max_upload_bytes:
        raise ValueError("File too large")
    if ext in (".txt", ".md"):
        return data.decode("utf-8", errors="replace")
    if ext == ".csv":
        rows = csv.reader(io.StringIO(data.decode("utf-8", errors="replace")))
        return "\n".join(", ".join(r) for r in rows)
    if ext == ".pdf":
        if not data.startswith(b"%PDF"):
            raise ValueError("Not a valid PDF")
        from pypdf import PdfReader
        return "\n\n".join((p.extract_text() or "") for p in PdfReader(io.BytesIO(data)).pages)
    import docx
    return "\n\n".join(p.text for p in docx.Document(io.BytesIO(data)).paragraphs)


def add_document(db: Session, business_id: int, title: str, text: str, source: str = "manual") -> KnowledgeDoc:
    pieces = chunk(text)
    if not pieces:
        raise ValueError("No extractable text")
    doc = KnowledgeDoc(business_id=business_id, title=title, source=source)
    doc.chunks = [KnowledgeChunk(business_id=business_id, text=p, embedding=embed(p)) for p in pieces]
    db.add(doc)
    db.commit()
    return doc


def reindex(db: Session, doc: KnowledgeDoc) -> None:
    for c in doc.chunks:
        c.embedding = embed(c.text)
    doc.version += 1
    db.commit()


def search(db: Session, business_id: int, query: str, k: int = 3) -> list[dict]:
    """Tenant filter is applied in SQL, before any scoring."""
    q = embed(query)
    rows = db.execute(select(KnowledgeChunk, KnowledgeDoc.title).join(KnowledgeDoc, KnowledgeDoc.id == KnowledgeChunk.doc_id)
                      .where(KnowledgeChunk.business_id == business_id)).all()
    scored = [{"score": sum(a * b for a, b in zip(q, c.embedding)), "text": c.text, "source": t, "chunk_id": c.id} for c, t in rows]
    scored.sort(key=lambda r: -r["score"])
    return [r for r in scored[:k] if r["score"] >= settings.min_retrieval_score]
