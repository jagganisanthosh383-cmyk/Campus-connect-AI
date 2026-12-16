"""Add shared authentication rate limit counters.

Revision ID: 0010_shared_auth_rate_limits
Revises: 0009_mobile_otp_auth
"""
import sqlalchemy as sa
from alembic import op


revision = "0010_shared_auth_rate_limits"
down_revision = "0009_mobile_otp_auth"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "auth_rate_limits",
        sa.Column("bucket", sa.String(length=64), nullable=False),
        sa.Column("key_hash", sa.String(length=64), nullable=False),
        sa.Column("window_started", sa.DateTime(timezone=True), nullable=False),
        sa.Column("count", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("bucket", "key_hash", name="pk_auth_rate_limits"),
    )
    op.create_index(
        "ix_auth_rate_limits_window_started", "auth_rate_limits", ["window_started"]
    )


def downgrade() -> None:
    op.drop_index("ix_auth_rate_limits_window_started", table_name="auth_rate_limits")
    op.drop_table("auth_rate_limits")
