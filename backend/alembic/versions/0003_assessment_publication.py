"""Add assessment types and draft/publication state.

Revision ID: 0003_assessment_publication
Revises: 0002_attendance_lifecycle
"""
import sqlalchemy as sa
from alembic import op

revision = "0003_assessment_publication"
down_revision = "0002_attendance_lifecycle"
branch_labels = None
depends_on = None

ASSESSMENT_TYPES = ("quiz", "assignment", "midterm", "final", "lab", "project", "other")


def upgrade() -> None:
    op.add_column(
        "assessments",
        sa.Column(
            "assessment_type",
            sa.String(length=30),
            nullable=False,
            server_default="other",
        ),
    )
    op.add_column(
        "assessments",
        sa.Column(
            "is_published",
            sa.Boolean(),
            nullable=False,
            server_default=sa.false(),
        ),
    )
    type_values = ", ".join(f"'{value}'" for value in ASSESSMENT_TYPES)
    with op.batch_alter_table("assessments") as batch_op:
        batch_op.create_check_constraint(
            "ck_assessments_assessment_type_valid",
            f"assessment_type IN ({type_values})",
        )


def downgrade() -> None:
    connection = op.get_bind()
    assessments = sa.table(
        "assessments",
        sa.column("id", sa.Uuid()),
        sa.column("assessment_type", sa.String(length=30)),
        sa.column("is_published", sa.Boolean()),
    )
    configured_assessment = connection.execute(
        sa.select(assessments.c.id)
        .where(
            sa.or_(
                assessments.c.assessment_type != "other",
                assessments.c.is_published.is_(True),
            )
        )
        .limit(1)
    ).first()
    if configured_assessment is not None:
        raise RuntimeError(
            "Cannot downgrade assessment publication after assessment types or published results "
            "have been recorded; the prior schema cannot represent those values."
        )
    with op.batch_alter_table("assessments") as batch_op:
        batch_op.drop_constraint("ck_assessments_assessment_type_valid", type_="check")
        batch_op.drop_column("is_published")
        batch_op.drop_column("assessment_type")
