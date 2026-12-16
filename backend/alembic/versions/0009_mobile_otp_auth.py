"""Add verified mobile identities and one-time OTP challenges.

Revision ID: 0009_mobile_otp_auth
Revises: 0008_auth_security_state
"""
import sqlalchemy as sa
from alembic import op


revision = "0009_mobile_otp_auth"
down_revision = "0008_auth_security_state"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("mobile_number", sa.String(length=16), nullable=True))
    op.add_column("users", sa.Column("mobile_verified_at", sa.DateTime(timezone=True), nullable=True))
    op.create_unique_constraint("uq_users_mobile_number", "users", ["mobile_number"])
    op.create_table(
        "mobile_otp_challenges",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("mobile_number", sa.String(length=16), nullable=False),
        sa.Column("purpose", sa.String(length=20), nullable=False),
        sa.Column("code_digest", sa.String(length=64), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("consumed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "purpose IN ('mobile_login', 'mobile_verify')",
            name="ck_mobile_otp_challenges_purpose_valid",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_mobile_otp_user_purpose_created",
        "mobile_otp_challenges",
        ["user_id", "purpose", "created_at"],
    )
    op.create_index(
        "ix_mobile_otp_phone_created",
        "mobile_otp_challenges",
        ["mobile_number", "created_at"],
    )
    op.create_index("ix_mobile_otp_expires_at", "mobile_otp_challenges", ["expires_at"])


def downgrade() -> None:
    op.drop_index("ix_mobile_otp_expires_at", table_name="mobile_otp_challenges")
    op.drop_index("ix_mobile_otp_phone_created", table_name="mobile_otp_challenges")
    op.drop_index("ix_mobile_otp_user_purpose_created", table_name="mobile_otp_challenges")
    op.drop_table("mobile_otp_challenges")
    op.drop_constraint("uq_users_mobile_number", "users", type_="unique")
    op.drop_column("users", "mobile_verified_at")
    op.drop_column("users", "mobile_number")
