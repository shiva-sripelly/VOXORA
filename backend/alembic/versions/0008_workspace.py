"""Add reversible workspace fields without changing existing records."""
from alembic import op
import sqlalchemy as sa

revision = "0008_workspace"
down_revision = "0007_admin_principals"
branch_labels = None
depends_on = None


def columns():
    return {
        "services": [sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.true())],
        "staff": [sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.true()),
                  sa.Column("service_ids", sa.JSON()), sa.Column("hours", sa.JSON()), sa.Column("leave", sa.JSON())],
        "customers": [sa.Column("archived", sa.Boolean(), nullable=False, server_default=sa.false())],
        "leads": [sa.Column("staff_id", sa.Integer(), sa.ForeignKey("staff.id", name="fk_lead_staff")),

                  sa.Column("notes", sa.Text())],
        "calls": [sa.Column("transcript_deleted", sa.Boolean(), nullable=False, server_default=sa.false()),
                  sa.Column("customer_id", sa.Integer(), sa.ForeignKey("customers.id", name="fk_call_customer"))],
        "appointments": [sa.Column("call_id", sa.Integer(), sa.ForeignKey("calls.id", name="fk_appt_call", ondelete="SET NULL")),
                         sa.Column("cancelled_at", sa.DateTime(timezone=True)), sa.Column("replaced_by", sa.Integer())],
        "knowledge_docs": [sa.Column("fingerprint", sa.String(64))],
    }


indexes = [
    ("ix_calls_customer_id", "calls", ["customer_id"], False),
    ("ix_appointments_call_id", "appointments", ["call_id"], False),
    ("ux_docs_tenant_content", "knowledge_docs", ["business_id", "fingerprint"], True),
]


def upgrade():
    db = op.get_bind()
    for table, fields in columns().items():
        existing = {col["name"] for col in sa.inspect(db).get_columns(table)}
        for field in fields:
            if field.name in existing:
                continue
            if db.dialect.name == "sqlite" and field.foreign_keys:
                # SQLite accepts nullable inline references without rebuilding the parent table.
                fk = next(iter(field.foreign_keys))
                cascade = " ON DELETE SET NULL" if fk.ondelete else ""
                op.execute(f"ALTER TABLE {table} ADD COLUMN {field.name} INTEGER REFERENCES {fk.target_fullname.split(".")[0]}(id){cascade}")
            else:
                op.add_column(table, field)
    for name, table, keys, unique in indexes:
        if name not in {idx["name"] for idx in sa.inspect(db).get_indexes(table)}:
            op.create_index(name, table, keys, unique=unique)


def downgrade():
    db = op.get_bind()
    for name, table, _, _ in indexes:
        op.drop_index(name, table_name=table)
    for table, fields in reversed(list(columns().items())):
        for field in reversed(fields):
            if db.dialect.name == "sqlite":
                op.execute(f"ALTER TABLE {table} DROP COLUMN {field.name}")
            else:
                op.drop_column(table, field.name)
