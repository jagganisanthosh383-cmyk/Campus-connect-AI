"""Explainable, provisional student analytics built only from academic records."""

from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from statistics import fmean
from typing import Any
from uuid import UUID


@dataclass(frozen=True)
class AnalyticsRules:
    attendance_threshold: float = 75.0
    assessment_threshold: float = 60.0
    minimum_attendance_sessions: int = 3
    minimum_assessments: int = 2
    trend_minimum_assessments: int = 4
    trend_minimum_dates: int = 3
    trend_change_threshold: float = 10.0
    attendance_risk_points: int = 30
    assessment_risk_points: int = 30
    decline_risk_points: int = 20
    medium_risk_score: int = 30
    high_risk_score: int = 60


@dataclass(frozen=True)
class AssessmentObservation:
    assessment_date: date
    score: float
    max_marks: float

    @property
    def percentage(self) -> float | None:
        if self.max_marks <= 0:
            return None
        return round(100 * self.score / self.max_marks, 2)


@dataclass(frozen=True)
class SubjectFacts:
    subject_id: UUID
    subject_code: str
    subject_name: str
    department_name: str = ""
    semester_number: int = 0
    academic_year: str = ""
    is_currently_enrolled: bool = True
    attendance_sessions: int = 0
    attendance_recorded: int = 0
    attendance_present: int = 0
    attendance_absent: int = 0
    attendance_excused: int = 0
    published_assessments: int = 0
    pending_assessments: int = 0
    graded_assessments: tuple[AssessmentObservation, ...] = ()


def analytics_rules_from_settings(settings: Any) -> AnalyticsRules:
    return AnalyticsRules(
        attendance_threshold=settings.analytics_attendance_threshold,
        assessment_threshold=settings.analytics_assessment_threshold,
        minimum_attendance_sessions=settings.analytics_min_attendance_sessions,
        minimum_assessments=settings.analytics_min_assessments,
        trend_minimum_assessments=settings.analytics_trend_min_assessments,
        trend_minimum_dates=settings.analytics_trend_min_dates,
        trend_change_threshold=settings.analytics_trend_change_threshold,
        attendance_risk_points=settings.analytics_attendance_risk_points,
        assessment_risk_points=settings.analytics_assessment_risk_points,
        decline_risk_points=settings.analytics_decline_risk_points,
        medium_risk_score=settings.analytics_medium_risk_score,
        high_risk_score=settings.analytics_high_risk_score,
    )


def public_rules(rules: AnalyticsRules) -> dict[str, Any]:
    return {
        "attendance_threshold": rules.attendance_threshold,
        "assessment_threshold": rules.assessment_threshold,
        "minimum_attendance_sessions": rules.minimum_attendance_sessions,
        "minimum_assessments": rules.minimum_assessments,
        "trend_minimum_assessments": rules.trend_minimum_assessments,
        "trend_minimum_dates": rules.trend_minimum_dates,
        "trend_change_threshold": rules.trend_change_threshold,
        "attendance_risk_points": rules.attendance_risk_points,
        "assessment_risk_points": rules.assessment_risk_points,
        "decline_risk_points": rules.decline_risk_points,
        "medium_risk_score": rules.medium_risk_score,
        "high_risk_score": rules.high_risk_score,
        "provisional": True,
        "formula": (
            "Risk score = configured attendance points + configured low-assessment points "
            "+ configured declining-trend points, capped at 100. Medium and high categories "
            "use the configured score cutoffs. A rule contributes only when its minimum "
            "evidence is available; missing records are not zero performance."
        ),
        "assumptions": [
            "Attendance uses eligible, non-cancelled class sessions; excused sessions are excluded from the percentage denominator.",
            "Published graded assessment percentages are normalized by each assessment's maximum marks.",
            "A trend compares mean percentages in the first and second chronological halves of distinct assessment dates.",
            "Risk rules are provisional support flags, not a validated prediction of future outcomes.",
        ],
    }


def _trend(
    observations: tuple[AssessmentObservation, ...], rules: AnalyticsRules
) -> dict[str, Any] | None:
    valid = sorted(
        (
            (item.assessment_date, item.percentage)
            for item in observations
            if item.percentage is not None
        ),
        key=lambda item: item[0],
    )
    if len(valid) < rules.trend_minimum_assessments:
        return None

    date_percentages: dict[date, list[float]] = defaultdict(list)
    for assessment_date, percentage in valid:
        date_percentages[assessment_date].append(float(percentage))
    ordered_dates = sorted(date_percentages)
    if len(ordered_dates) < rules.trend_minimum_dates:
        return None

    split = len(ordered_dates) // 2
    first_period = fmean(
        fmean(date_percentages[assessment_date]) for assessment_date in ordered_dates[:split]
    )
    last_period = fmean(
        fmean(date_percentages[assessment_date]) for assessment_date in ordered_dates[split:]
    )
    change = round(last_period - first_period, 2)
    if change <= -rules.trend_change_threshold:
        direction = "declining"
    elif change >= rules.trend_change_threshold:
        direction = "improving"
    else:
        direction = "stable"
    return {
        "direction": direction,
        "change_percentage_points": change,
        "assessment_count": len(valid),
        "date_count": len(ordered_dates),
        "method": "difference between the second-half and first-half chronological mean percentages",
    }


def calculate_student_analytics(
    subjects: list[SubjectFacts], rules: AnalyticsRules
) -> dict[str, Any]:
    subject_rows: list[dict[str, Any]] = []
    all_assessments: list[AssessmentObservation] = []
    total_sessions = total_present = total_absent = total_excused = 0
    total_recorded = 0

    for facts in sorted(subjects, key=lambda item: (item.subject_code, str(item.subject_id))):
        countable_sessions = max(0, facts.attendance_present + facts.attendance_absent)
        attendance_percentage = (
            round(100 * facts.attendance_present / countable_sessions, 2)
            if countable_sessions
            else None
        )
        graded = tuple(
            item for item in facts.graded_assessments if item.percentage is not None
        )
        percentages = [float(item.percentage) for item in graded if item.percentage is not None]
        average_percentage = round(fmean(percentages), 2) if percentages else None
        average_score = round(fmean(item.score for item in graded), 2) if graded else None
        trend = _trend(graded, rules)
        all_assessments.extend(graded)
        total_sessions += facts.attendance_sessions
        total_present += facts.attendance_present
        total_absent += facts.attendance_absent
        total_excused += facts.attendance_excused
        total_recorded += facts.attendance_recorded

        subject_rows.append(
            {
                "subject_id": facts.subject_id,
                "subject_code": facts.subject_code,
                "subject_name": facts.subject_name,
                "department_name": facts.department_name,
                "semester_number": facts.semester_number,
                "academic_year": facts.academic_year,
                "is_currently_enrolled": facts.is_currently_enrolled,
                "attendance": {
                    "session_count": facts.attendance_sessions,
                    "recorded_count": facts.attendance_recorded,
                    "missing_record_count": max(
                        0, facts.attendance_sessions - facts.attendance_recorded
                    ),
                    "present_count": facts.attendance_present,
                    "absent_count": facts.attendance_absent,
                    "excused_count": facts.attendance_excused,
                    "countable_session_count": countable_sessions,
                    "percentage": attendance_percentage,
                    "data_status": (
                        "incomplete"
                        if facts.attendance_sessions > facts.attendance_recorded
                        else "insufficient"
                        if countable_sessions == 0
                        else "available"
                    ),
                },
                "assessment": {
                    "published_assessment_count": facts.published_assessments,
                    "graded_assessment_count": len(graded),
                    "pending_assessment_count": facts.pending_assessments,
                    "average_score": average_score,
                    "average_percentage": average_percentage,
                    "data_status": "available" if graded else "insufficient",
                },
                "trend": trend,
            }
        )

    total_countable = max(0, total_present + total_absent)
    overall_attendance = (
        round(100 * total_present / total_countable, 2) if total_countable else None
    )
    valid_assessments = [item for item in all_assessments if item.percentage is not None]
    overall_assessment = (
        round(fmean(float(item.percentage) for item in valid_assessments), 2)
        if valid_assessments
        else None
    )
    overall_trend = _trend(tuple(valid_assessments), rules)

    attendance_evidence = total_countable >= rules.minimum_attendance_sessions
    assessment_evidence = len(valid_assessments) >= rules.minimum_assessments
    has_evidence = attendance_evidence or assessment_evidence or overall_trend is not None

    risk_points = 0
    risk_reasons: list[dict[str, Any]] = []
    below_attendance = [
        row
        for row in subject_rows
        if row["attendance"]["countable_session_count"] >= rules.minimum_attendance_sessions
        and row["attendance"]["percentage"] is not None
        and row["attendance"]["percentage"] < rules.attendance_threshold
    ]
    if attendance_evidence and overall_attendance is not None and overall_attendance < rules.attendance_threshold:
        risk_points += rules.attendance_risk_points
        risk_reasons.append(
            {
                "code": "low_attendance",
                "points": rules.attendance_risk_points,
                "reason": (
                    f"Overall attendance is {overall_attendance}% across {total_countable} "
                    f"recorded, countable sessions, below the configured {rules.attendance_threshold}% threshold."
                ),
            }
        )
    elif below_attendance:
        codes = ", ".join(row["subject_code"] for row in below_attendance)
        risk_points += rules.attendance_risk_points
        risk_reasons.append(
            {
                "code": "subject_attendance",
                "points": rules.attendance_risk_points,
                "reason": (
                    f"Attendance is below {rules.attendance_threshold}% in {codes}, with enough "
                    "recorded, countable sessions to apply this rule."
                ),
            }
        )

    low_assessment_subjects = [
        row
        for row in subject_rows
        if row["assessment"]["graded_assessment_count"] >= rules.minimum_assessments
        and row["assessment"]["average_percentage"] is not None
        and row["assessment"]["average_percentage"] < rules.assessment_threshold
    ]
    if assessment_evidence and overall_assessment is not None and overall_assessment < rules.assessment_threshold:
        risk_points += rules.assessment_risk_points
        risk_reasons.append(
            {
                "code": "low_assessment_performance",
                "points": rules.assessment_risk_points,
                "reason": (
                    f"Average published assessment performance is {overall_assessment}% across "
                    f"{len(valid_assessments)} graded assessments, below the configured "
                    f"{rules.assessment_threshold}% threshold."
                ),
            }
        )
    elif low_assessment_subjects:
        codes = ", ".join(row["subject_code"] for row in low_assessment_subjects)
        risk_points += rules.assessment_risk_points
        risk_reasons.append(
            {
                "code": "subject_assessment_performance",
                "points": rules.assessment_risk_points,
                "reason": (
                    f"Average assessment performance is below {rules.assessment_threshold}% "
                    f"in {codes}, with enough graded assessments to apply this rule."
                ),
            }
        )

    declining_subjects = [
        row for row in subject_rows if row["trend"] and row["trend"]["direction"] == "declining"
    ]
    if declining_subjects or (overall_trend and overall_trend["direction"] == "declining"):
        risk_points += rules.decline_risk_points
        if declining_subjects:
            decline_details = ", ".join(
                f"{row['subject_code']} ({row['trend']['change_percentage_points']} percentage points)"
                for row in declining_subjects
            )
            reason = f"A declining performance trend is supported in {decline_details}."
        else:
            reason = (
                "Overall chronological assessment performance declined by "
                f"{abs(overall_trend['change_percentage_points'])} percentage points."
            )
        risk_reasons.append(
            {
                "code": "declining_performance",
                "points": rules.decline_risk_points,
                "reason": reason,
            }
        )

    risk_points = min(100, risk_points)
    if not has_evidence:
        risk_score = None
        risk_category = None
        risk_status = "insufficient"
        risk_reasons = []
    else:
        risk_score = risk_points
        risk_category = (
            "high"
            if risk_score >= rules.high_risk_score
            else "medium"
            if risk_score >= rules.medium_risk_score
            else "low"
        )
        risk_status = (
            "sufficient"
            if attendance_evidence
            and assessment_evidence
            and total_sessions == total_recorded
            else "partial"
        )
        if not risk_reasons:
            risk_reasons.append(
                {
                    "code": "no_triggered_rules",
                    "points": 0,
                    "reason": "No configured risk rule was triggered by the available records.",
                }
            )

    recommendations: list[dict[str, Any]] = []
    improvement_subjects: list[dict[str, Any]] = []
    for row in subject_rows:
        reasons: list[str] = []
        attendance = row["attendance"]
        assessment = row["assessment"]
        if (
            attendance["countable_session_count"] >= rules.minimum_attendance_sessions
            and attendance["percentage"] is not None
            and attendance["percentage"] < rules.attendance_threshold
        ):
            reason = (
                f"{attendance['percentage']}% attendance over {attendance['countable_session_count']} "
                f"recorded, countable sessions is below {rules.attendance_threshold}%."
            )
            reasons.append(reason)
            recommendations.append(
                {
                    "subject_id": row["subject_id"],
                    "subject_code": row["subject_code"],
                    "kind": "attendance",
                    "priority": "high" if attendance["percentage"] < 50 else "medium",
                    "recommendation": (
                        f"Prioritize upcoming classes in {row['subject_code']} and contact the "
                        "instructor about missed sessions."
                        if row["is_currently_enrolled"]
                        else f"Review missed sessions in completed subject {row['subject_code']} and plan regular attendance if you take it again."
                    ),
                    "reason": reason,
                }
            )
        if (
            assessment["graded_assessment_count"] >= rules.minimum_assessments
            and assessment["average_percentage"] is not None
            and assessment["average_percentage"] < rules.assessment_threshold
        ):
            reason = (
                f"Average published assessment performance is {assessment['average_percentage']}% "
                f"across {assessment['graded_assessment_count']} graded assessments, below "
                f"{rules.assessment_threshold}%."
            )
            reasons.append(reason)
            recommendations.append(
                {
                    "subject_id": row["subject_id"],
                    "subject_code": row["subject_code"],
                    "kind": "assessment_performance",
                    "priority": "high" if assessment["average_percentage"] < 40 else "medium",
                    "recommendation": (
                        f"Schedule focused revision and practice questions for {row['subject_code']}, "
                        "then review the next assessment with the instructor."
                    ),
                    "reason": reason,
                }
            )
        trend = row["trend"]
        if trend and trend["direction"] == "declining":
            reason = (
                f"The chronological mean percentage changed by "
                f"{trend['change_percentage_points']} points over {trend['date_count']} assessment dates."
            )
            reasons.append(reason)
            recommendations.append(
                {
                    "subject_id": row["subject_id"],
                    "subject_code": row["subject_code"],
                    "kind": "declining_trend",
                    "priority": "high",
                    "recommendation": (
                        f"Review recent assessment feedback in {row['subject_code']} and plan "
                        "regular revision before the next assessment."
                    ),
                    "reason": reason,
                }
            )
        if reasons:
            improvement_subjects.append(
                {
                    "subject_id": row["subject_id"],
                    "subject_code": row["subject_code"],
                    "subject_name": row["subject_name"],
                    "reasons": reasons,
                }
            )

    return {
        "attendance": {
            "session_count": total_sessions,
            "recorded_count": total_recorded,
            "missing_record_count": max(0, total_sessions - total_recorded),
            "present_count": total_present,
            "absent_count": total_absent,
            "excused_count": total_excused,
            "countable_session_count": total_countable,
            "percentage": overall_attendance,
            "data_status": (
                "incomplete"
                if total_sessions > total_recorded
                else "insufficient"
                if total_countable == 0
                else "available"
            ),
        },
        "assessment": {
            "published_assessment_count": sum(row["assessment"]["published_assessment_count"] for row in subject_rows),
            "graded_assessment_count": len(valid_assessments),
            "pending_assessment_count": sum(row["assessment"]["pending_assessment_count"] for row in subject_rows),
            "average_percentage": overall_assessment,
            "data_status": "available" if valid_assessments else "insufficient",
        },
        "trend": overall_trend,
        "risk": {
            "category": risk_category,
            "score": risk_score,
            "data_status": risk_status,
            "reasons": risk_reasons,
        },
        "subjects": subject_rows,
        "subjects_requiring_improvement": improvement_subjects,
        "recommendations": recommendations,
    }


def risk_category_counts(students: list[dict[str, Any]]) -> dict[str, int]:
    counts = {"low": 0, "medium": 0, "high": 0, "insufficient": 0}
    for student in students:
        risk = student["analytics"]["risk"]
        category = risk["category"]
        counts[category if category in counts else "insufficient"] += 1
    return counts
