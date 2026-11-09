"""Add recurring class timetable entries.

Revision ID: 0004_class_timetable
Revises: 0003_assessment_publication
"""
import sqlalchemy as sa
from alembic import op

revision = "0004_class_timetable"
down_revision = "0003_assessment_publication"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "class_timetable_entries",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("subject_id", sa.Uuid(), nullable=False),
        sa.Column("faculty_profile_id", sa.Uuid(), nullable=False),
        sa.Column("weekday", sa.String(length=9), nullable=False),
        sa.Column("starts_at", sa.Time(), nullable=False),
        sa.Column("ends_at", sa.Time(), nullable=False),
        sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint(
            "weekday IN ('monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday')",
            name="ck_class_timetable_entries_weekday_valid",
        ),
        sa.CheckConstraint("ends_at > starts_at", name="ck_class_timetable_entries_time_range_valid"),
        sa.ForeignKeyConstraint(
            ["faculty_profile_id", "subject_id"],
            ["faculty_assignments.faculty_id", "faculty_assignments.subject_id"],
            ondelete="RESTRICT",
            name="fk_class_timetable_entries_faculty_assignment",
        ),
        sa.ForeignKeyConstraint(
            ["subject_id"],
            ["subjects.id"],
            ondelete="RESTRICT",
            name="fk_class_timetable_entries_subject_id_subjects",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_class_timetable_entries"),
    )
    op.create_index(
        "ix_class_timetable_weekday_faculty",
        "class_timetable_entries",
        ["weekday", "faculty_profile_id"],
    )
    op.create_index(
        "ix_class_timetable_weekday_subject",
        "class_timetable_entries",
        ["weekday", "subject_id"],
    )


def downgrade() -> None:
    op.drop_index("ix_class_timetable_weekday_subject", table_name="class_timetable_entries")
    op.drop_index("ix_class_timetable_weekday_faculty", table_name="class_timetable_entries")
    op.drop_table("class_timetable_entries")
