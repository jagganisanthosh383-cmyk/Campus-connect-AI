"""Add optional name and phone fields to student profiles.

Revision ID: 0005_student_profile_details
Revises: 0004_class_timetable
"""
import sqlalchemy as sa
from alembic import op

revision = "0005_student_profile_details"
down_revision = "0004_class_timetable"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("student_profiles", sa.Column("name", sa.String(length=160), nullable=True))
    op.add_column(
        "student_profiles",
        sa.Column("phone_number", sa.String(length=32), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("student_profiles", "phone_number")
    op.drop_column("student_profiles", "name")
