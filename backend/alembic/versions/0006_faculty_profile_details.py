"""Add optional name and phone fields to faculty profiles.

Revision ID: 0006_faculty_profile_details
Revises: 0005_student_profile_details
"""

import sqlalchemy as sa
from alembic import op

revision = "0006_faculty_profile_details"
down_revision = "0005_student_profile_details"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("faculty_profiles", sa.Column("name", sa.String(length=160), nullable=True))
    op.add_column(
        "faculty_profiles",
        sa.Column("phone_number", sa.String(length=32), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("faculty_profiles", "phone_number")
    op.drop_column("faculty_profiles", "name")
