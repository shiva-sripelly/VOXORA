"""Document ingestion and tenant-scoped lexical or semantic retrieval."""
import csv
import hashlib
import io
import math
import re
import heapq
import unicodedata
from pathlib import Path

from pgvector.sqlalchemy import Vector
from sqlalchemy import and_, cast, func, literal, select, update
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError
from fastapi import HTTPException
from zipfile import ZipFile

from ..config import settings
from ..models import KnowledgeChunk, KnowledgeDoc
from .embeddings import (
    EmbeddingError, EmbeddingInputError, EmbeddingProfile, MAX_DOCUMENT_CHUNK_BYTES,
    build_embedding_provider, embedding_profile, normalize_vector,
)

DIM = 512
STOP = set("a an the is are was were of to in on for and or do does you your we our i it at be can with how what when".split())
ALLOWED_EXT = {".txt", ".md", ".csv", ".pdf", ".docx"}
MAX_SEMANTIC_CHUNKS = 1000


class ConcurrentReindexError(Exception):
    pass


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


def _split_word(word: str, byte_limit: int):
    if len(word.encode("utf-8")) <= byte_limit:
        yield word
        return
    part = []
    used = 0
    for char in word:
        width = len(char.encode("utf-8"))
        if used + width > byte_limit:
            yield "".join(part)
            used = 0
            part = []
        part.append(char)
        used += width
    if part:
        yield "".join(part)


def chunk(text: str, size: int = 90, overlap: int = 15, *, byte_limit: int | None = None) -> list[str]:
    text = unicodedata.normalize("NFC", text.replace("\r\n", "\n").replace("\r", "\n").replace("\x00", ""))
    out = []
    for paragraph in re.split(r"\n\s*\n", text):
        words = paragraph.split()
        if byte_limit is not None:
            words = [part for word in words for part in _split_word(word, byte_limit)]
            widths = [len(word.encode("utf-8")) for word in words]
        offset = 0
        while offset < len(words):
            end = min(offset + size, len(words))
            if byte_limit is not None:
                end, used = offset, 0
                while end < min(offset + size, len(words)) and used + widths[end] + (end > offset) <= byte_limit:
                    used += widths[end] + (end > offset)
                    end += 1
            out.append(" ".join(words[offset:end]))
            if end == len(words):
                break
            offset = max(offset + 1, end - min(overlap, (end - offset) // 2 if byte_limit else overlap))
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
    with ZipFile(io.BytesIO(data)) as archive:
        if sum(item.file_size for item in archive.infolist()) > 20_000_000 or len(archive.infolist()) > 500:
            raise ValueError("Document archive too large")
    import docx
    return "\n\n".join(p.text for p in docx.Document(io.BytesIO(data)).paragraphs)


def _semantic_enabled() -> bool:
    return settings.knowledge_retrieval_mode == "semantic"


def _vectors(pieces: list[str], title: str) -> tuple[EmbeddingProfile, list[list[float]]]:
    if len(pieces) > MAX_SEMANTIC_CHUNKS:
        raise EmbeddingInputError("Document has too many indexable chunks; split it into smaller files")
    provider = build_embedding_provider(settings)
    profile = embedding_profile(settings)
    if provider.profile != profile:
        raise EmbeddingError("Embedding profile mismatch")
    vectors = provider.embed_documents(pieces, title=title)
    if len(vectors) != len(pieces):
        raise EmbeddingError("Incomplete embedding batch")
    return profile, [normalize_vector(item, profile.dimensions) for item in vectors]


def _set_semantic(row: KnowledgeChunk, profile: EmbeddingProfile, vector: list[float]) -> None:
    row.semantic_embedding = vector
    row.semantic_provider = profile.provider
    row.semantic_model = profile.model
    row.semantic_dimensions = profile.dimensions


def add_document(db: Session, business_id: int, title: str, text: str, source: str = "manual") -> KnowledgeDoc:
    if len(text) > 200_000 or "\x00" in text or not title.strip():
        raise ValueError("Invalid document content or title")
    fingerprint = hashlib.sha256(text.strip().encode()).hexdigest()
    if db.scalar(select(KnowledgeDoc.id).where(KnowledgeDoc.business_id == business_id, KnowledgeDoc.fingerprint == fingerprint)):
        raise HTTPException(409, "This content is already indexed")
    semantic = _semantic_enabled()
    pieces = chunk(text, byte_limit=MAX_DOCUMENT_CHUNK_BYTES if semantic else None)
    if not pieces:
        raise ValueError("No extractable text")
    doc = KnowledgeDoc(business_id=business_id, title=title, source=source, fingerprint=fingerprint)
    doc.chunks = [KnowledgeChunk(business_id=business_id, text=piece, embedding=embed(piece)) for piece in pieces]
    if semantic:
        profile, vectors = _vectors(pieces, title)
        for item, vector in zip(doc.chunks, vectors, strict=True):
            _set_semantic(item, profile, vector)
    db.add(doc)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "This content is already indexed") from None
    return doc


def reindex(db: Session, doc: KnowledgeDoc) -> None:
    rows = db.scalars(select(KnowledgeChunk).where(
        KnowledgeChunk.doc_id == doc.id, KnowledgeChunk.business_id == doc.business_id,
    ).order_by(KnowledgeChunk.id)).all()
    if not rows:
        raise ValueError("No extractable text")
    version = doc.version
    semantic = _vectors([row.text for row in rows], doc.title) if _semantic_enabled() else None
    try:
        compare = db.execute(update(KnowledgeDoc).where(
            KnowledgeDoc.id == doc.id, KnowledgeDoc.business_id == doc.business_id, KnowledgeDoc.version == version,
        ).values(version=version + 1).execution_options(synchronize_session=False))
        if compare.rowcount != 1:
            raise ConcurrentReindexError()
        if semantic:
            profile, vectors = semantic
            for row, vector in zip(rows, vectors, strict=True):
                _set_semantic(row, profile, vector)
        else:
            for row in rows:
                row.embedding = embed(row.text)
        db.commit()
    except Exception:
        db.rollback()
        raise
    db.refresh(doc)


def _profile_filters(profile: EmbeddingProfile):
    return (
        KnowledgeChunk.semantic_provider == profile.provider,
        KnowledgeChunk.semantic_model == profile.model,
        KnowledgeChunk.semantic_dimensions == profile.dimensions,
        KnowledgeChunk.semantic_embedding.is_not(None),
    )


def _scoped(statement, business_id: int):
    return statement.select_from(KnowledgeChunk).join(
        KnowledgeDoc, KnowledgeDoc.id == KnowledgeChunk.doc_id,
    ).where(KnowledgeChunk.business_id == business_id, KnowledgeDoc.business_id == business_id)


def retrieval_status() -> dict:
    return {"engine": settings.knowledge_retrieval_mode, "max_upload_bytes": settings.max_upload_bytes}


def list_documents(db: Session, business_id: int) -> list[dict]:
    fields = (KnowledgeDoc.id, KnowledgeDoc.title, KnowledgeDoc.source, KnowledgeDoc.version)
    chunks = func.count(KnowledgeChunk.id)
    indexed = chunks.filter(*_profile_filters(embedding_profile(settings))) if _semantic_enabled() else chunks
    stmt = select(*fields, chunks.label("chunks"), indexed.label("indexed")).outerjoin(
        KnowledgeChunk, and_(
            KnowledgeChunk.doc_id == KnowledgeDoc.id, KnowledgeChunk.business_id == KnowledgeDoc.business_id,
        ),
    ).where(KnowledgeDoc.business_id == business_id).group_by(*fields).order_by(KnowledgeDoc.id)
    return [
        {"id": row.id, "title": row.title, "source": row.source, "version": row.version, "chunks": row.chunks,
         "index_status": "ready" if row.chunks and row.chunks == row.indexed else "needs_reindex"}
        for row in db.execute(stmt)
    ]


def has_indexed_knowledge(db: Session, business_id: int) -> bool:
    stmt = _scoped(select(KnowledgeChunk.id), business_id)
    if _semantic_enabled():
        stmt = stmt.where(*_profile_filters(embedding_profile(settings)))
    return db.scalar(stmt.limit(1)) is not None


def _hit(score, text, source, chunk_id, document_id, version):
    return dict(score=float(score), text=text, source=source, chunk_id=chunk_id,
                document_id=document_id, document_version=version)


def search(db: Session, business_id: int, query: str, k: int | None = None) -> list[dict]:
    """Exact ranking after tenant and profile filters; SQLite is the local compatibility adapter."""
    if not query.strip():
        return []
    metadata = (KnowledgeChunk.text, KnowledgeDoc.title, KnowledgeChunk.id, KnowledgeDoc.id, KnowledgeDoc.version)
    if _semantic_enabled():
        profile = embedding_profile(settings)
        filters = _profile_filters(profile)
        if db.scalar(_scoped(select(KnowledgeChunk.id), business_id).where(*filters).limit(1)) is None:
            return []
        provider = build_embedding_provider(settings)
        if provider.profile != profile:
            raise EmbeddingError("Embedding profile mismatch")
        q = normalize_vector(provider.embed_query(query.strip()), profile.dimensions)
        threshold = settings.semantic_min_score
        limit = min(settings.semantic_result_limit, k) if k is not None else settings.semantic_result_limit
        if db.get_bind().dialect.name == "postgresql":
            candidates = _scoped(select(
                KnowledgeChunk.semantic_embedding, KnowledgeChunk.text, KnowledgeDoc.title,
                KnowledgeChunk.id.label("chunk_id"), KnowledgeDoc.id.label("document_id"), KnowledgeDoc.version,
            ), business_id).where(*filters).cte().prefix_with("MATERIALIZED", dialect="postgresql")
            c = candidates.c
            distance = func.cosine_distance(c.semantic_embedding, cast(literal(q, type_=Vector()), Vector()))
            stmt = select(1 - distance, c.text, c.title, c.chunk_id, c.document_id, c.version).where(
                distance <= 1 - threshold,
            ).order_by(distance, c.chunk_id).limit(limit)
            return [_hit(*row) for row in db.execute(stmt)]
        rows = db.execute(_scoped(select(KnowledgeChunk.semantic_embedding, *metadata), business_id).where(*filters))
    else:
        q = embed(query)
        threshold, limit = settings.min_retrieval_score, k if k is not None else 3
        rows = db.execute(_scoped(select(KnowledgeChunk.embedding, *metadata), business_id))
    hits = (_hit(sum(a * b for a, b in zip(q, vector)), *values)
            for vector, *values in rows.yield_per(100))
    return heapq.nsmallest(limit, (hit for hit in hits if hit["score"] >= threshold),
                           key=lambda hit: (-hit["score"], hit["chunk_id"]))
