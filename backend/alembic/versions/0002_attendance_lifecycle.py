
"""Preserve enrollment periods and support cancelled attendance sessions.

Revision ID: 0002_attendance_lifecycle
Revises: 0001_initial
"""
import sqlalchemy as sa
from alembic import op

revision = "0002_attendance_lifecycle"
down_revision = "0001_initial"
branch_labels = None
depends_on = None


def upgrade() -> None:
    connection = op.get_bind()
    inspector = sa.inspect(connection)

    # Handle columns that may already exist because a previous attempt
    # partially completed the migration.
    enrollment_columns = {
        column["name"] for column in inspector.get_columns("enrollments")
    }
    attendance_columns = {
        column["name"]
        for column in inspector.get_columns("attendance_sessions")
    }

    if "active_key" not in enrollment_columns:
        op.add_column(
            "enrollments",
            sa.Column("active_key", sa.String(length=80), nullable=True),
        )

    if "ended_at" not in enrollment_columns:
        op.add_column(
            "enrollments",
            sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
        )

    if "cancelled_at" not in attendance_columns:
        op.add_column(
            "attendance_sessions",
            sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        )

    # Refresh the schema after adding columns.
    inspector = sa.inspect(connection)
    indexes = {index["name"]: index for index in inspector.get_indexes("enrollments")}
    foreign_keys = {
        fk["name"]: fk for fk in inspector.get_foreign_keys("enrollments")
    }

    # Populate active_key for existing enrollments.
    connection.execute(
        sa.text("""
            UPDATE enrollments
            SET active_key = CONCAT(student_id, ':', subject_id)
            WHERE active_key IS NULL
        """)
    )

    # The old unique index supports the student foreign key in MySQL.
    # Create a separate index, then drop and recreate the foreign key.
    if "ix_enrollments_student_id" not in indexes:
        op.create_index(
            "ix_enrollments_student_id",
            "enrollments",
            ["student_id"],
            unique=False,
        )

    if "fk_enrollments_student_id_student_profiles" in foreign_keys:
        op.drop_constraint(
            "fk_enrollments_student_id_student_profiles",
            "enrollments",
            type_="foreignkey",
        )

    inspector = sa.inspect(connection)
    indexes = {index["name"]: index for index in inspector.get_indexes("enrollments")}

    if "uq_enrollments_student_id" in indexes:
        op.drop_constraint(
            "uq_enrollments_student_id",
            "enrollments",
            type_="unique",
        )

    if "uq_enrollments_active_key" not in {
        index["name"] for index in sa.inspect(connection).get_indexes("enrollments")
    }:
        op.create_unique_constraint(
            "uq_enrollments_active_key",
            "enrollments",
            ["active_key"],
        )

    if "fk_enrollments_student_id_student_profiles" not in {
        fk["name"]
        for fk in sa.inspect(connection).get_foreign_keys("enrollments")
    }:
        op.create_foreign_key(
            "fk_enrollments_student_id_student_profiles",
            "enrollments",
            "student_profiles",
            ["student_id"],
            ["id"],
            ondelete="CASCADE",
        )


def downgrade() -> None:
    connection = op.get_bind()
    enrollments = sa.table(
        "enrollments",
        sa.column("student_id", sa.Uuid()),
        sa.column("subject_id", sa.Uuid()),
    )
    duplicate_history = connection.execute(
        sa.select(enrollments.c.student_id, enrollments.c.subject_id)
        .group_by(enrollments.c.student_id, enrollments.c.subject_id)
        .having(sa.func.count() > 1)
        .limit(1)
    ).first()

    if duplicate_history is not None:
        raise RuntimeError(
            "Cannot downgrade attendance lifecycle migration after a student has re-enrolled; "
            "the prior schema cannot represent multiple enrollment periods."
        )

    op.drop_column("attendance_sessions", "cancelled_at")

    op.drop_constraint(
        "fk_enrollments_student_id_student_profiles",
        "enrollments",
        type_="foreignkey",
    )

    op.drop_constraint(
        "uq_enrollments_active_key",
        "enrollments",
        type_="unique",
    )

    op.create_unique_constraint(
        "uq_enrollments_student_id",
        "enrollments",
        ["student_id", "subject_id"],
    )

    op.create_foreign_key(
        "fk_enrollments_student_id_student_profiles",
        "enrollments",
        "student_profiles",
        ["student_id"],
        ["id"],
        ondelete="CASCADE",
    )

    op.drop_index("ix_enrollments_student_id", table_name="enrollments")
    op.drop_column("enrollments", "active_key")
    op.drop_column("enrollments", "ended_at")
