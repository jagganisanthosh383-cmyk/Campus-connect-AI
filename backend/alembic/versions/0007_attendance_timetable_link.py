"""Link attendance sessions to recurring timetable entries.

Revision ID: 0007_attendance_timetable_link
Revises: 0006_faculty_profile_details
"""

import sqlalchemy as sa
from alembic import op

revision = "0007_attendance_timetable_link"
down_revision = "0006_faculty_profile_details"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    columns = {column["name"] for column in inspector.get_columns("attendance_sessions")}
    if "timetable_entry_id" not in columns:
        op.add_column(
            "attendance_sessions",
            sa.Column("timetable_entry_id", sa.Uuid(), nullable=True),
        )

    inspector = sa.inspect(op.get_bind())
    foreign_key_exists = any(
        foreign_key["constrained_columns"] == ["timetable_entry_id"]
        and foreign_key["referred_table"] == "class_timetable_entries"
        for foreign_key in inspector.get_foreign_keys("attendance_sessions")
    )
    if not foreign_key_exists:
        op.create_foreign_key(
            "fk_att_sessions_timetable_entry",
            "attendance_sessions",
            "class_timetable_entries",
            ["timetable_entry_id"],
            ["id"],
            ondelete="RESTRICT",
        )

    inspector = sa.inspect(op.get_bind())
    unique_exists = any(
        constraint["column_names"] == ["timetable_entry_id", "held_on"]
        for constraint in inspector.get_unique_constraints("attendance_sessions")
    )
    if not unique_exists:
        op.create_unique_constraint(
            "uq_attendance_sessions_timetable_date",
            "attendance_sessions",
            ["timetable_entry_id", "held_on"],
        )


def downgrade() -> None:
    op.drop_constraint(
        "uq_attendance_sessions_timetable_date",
        "attendance_sessions",
        type_="unique",
    )
    op.drop_constraint(
        "fk_attendance_sessions_timetable_entry_id_class_timetable_entries",
        "attendance_sessions",
        type_="foreignkey",
    )
    op.drop_column("attendance_sessions", "timetable_entry_id")
