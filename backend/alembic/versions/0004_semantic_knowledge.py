"""Add a separate semantic index without converting lexical vectors.

Revision ID: 0004_semantic_knowledge
Revises: 0003_call_session_state
"""
from alembic import op
import sqlalchemy as sa
from pgvector.sqlalchemy import Vector

revision = "0004_semantic_knowledge"
down_revision = "0003_call_session_state"
branch_labels = None
depends_on = None

TABLE = "knowledge_chunks"
PROFILE = ["business_id", "semantic_provider", "semantic_model", "semantic_dimensions"]
COHERENT_PROFILE = """(
    semantic_embedding IS NULL AND semantic_provider IS NULL
    AND semantic_model IS NULL AND semantic_dimensions IS NULL
) OR (
    semantic_embedding IS NOT NULL AND semantic_provider IS NOT NULL
    AND semantic_model IS NOT NULL AND semantic_dimensions IS NOT NULL
    AND semantic_dimensions > 0
)"""


def upgrade():
    postgres = op.get_bind().dialect.name == "postgresql"
    if postgres:
        op.execute("CREATE EXTENSION IF NOT EXISTS vector")
    op.add_column(TABLE, sa.Column("semantic_embedding", Vector() if postgres else sa.JSON(), nullable=True))
    op.add_column(TABLE, sa.Column("semantic_provider", sa.String(32), nullable=True))
    op.add_column(TABLE, sa.Column("semantic_model", sa.String(128), nullable=True))
    op.add_column(TABLE, sa.Column("semantic_dimensions", sa.Integer(), nullable=True))
    if postgres:
        op.create_check_constraint("ck_knowledge_semantic_profile", TABLE, COHERENT_PROFILE)
        op.create_check_constraint("ck_knowledge_semantic_dims", TABLE, "vector_dims(semantic_embedding) = semantic_dimensions")
    op.create_index("ix_knowledge_semantic_profile", TABLE, PROFILE)
    op.create_index("ix_knowledge_chunks_doc_id", TABLE, ["doc_id"])


def downgrade():
    postgres = op.get_bind().dialect.name == "postgresql"
    op.drop_index("ix_knowledge_chunks_doc_id", table_name=TABLE)
    op.drop_index("ix_knowledge_semantic_profile", table_name=TABLE)
    if postgres:
        op.drop_constraint("ck_knowledge_semantic_dims", TABLE, type_="check")
        op.drop_constraint("ck_knowledge_semantic_profile", TABLE, type_="check")
    with op.batch_alter_table(TABLE) as batch:
        for column in ("semantic_dimensions", "semantic_model", "semantic_provider", "semantic_embedding"):
            batch.drop_column(column)
    # The vector extension can also serve unrelated database objects.
