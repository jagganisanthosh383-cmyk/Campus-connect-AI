from datetime import date, timedelta
from uuid import uuid4

from app.analytics import (
    AnalyticsRules,
    AssessmentObservation,
    SubjectFacts,
    calculate_student_analytics,
)


def subject(**overrides):
    values = {
        "subject_id": uuid4(),
        "subject_code": "CS101",
        "subject_name": "Programming",
    }
    values.update(overrides)
    return SubjectFacts(**values)


def test_attendance_uses_recorded_present_and_absent_and_marks_missing_incomplete():
    analytics = calculate_student_analytics(
        [
            subject(
                attendance_sessions=5,
                attendance_recorded=4,
                attendance_present=2,
                attendance_absent=1,
                attendance_excused=1,
            )
        ],
        AnalyticsRules(),
    )

    attendance = analytics["attendance"]
    assert attendance["percentage"] == 66.67
    assert attendance["countable_session_count"] == 3
    assert attendance["missing_record_count"] == 1
    assert attendance["data_status"] == "incomplete"
    assert analytics["risk"]["category"] == "medium"
    assert analytics["risk"]["data_status"] == "partial"
    assert analytics["risk"]["reasons"][0]["code"] == "low_attendance"


def test_missing_attendance_and_ungraded_assessments_are_not_zero_performance():
    analytics = calculate_student_analytics(
        [
            subject(
                attendance_sessions=3,
                attendance_recorded=0,
                published_assessments=2,
                pending_assessments=2,
            )
        ],
        AnalyticsRules(),
    )

    assert analytics["attendance"]["percentage"] is None
    assert analytics["attendance"]["data_status"] == "incomplete"
    assert analytics["assessment"]["average_percentage"] is None
    assert analytics["assessment"]["data_status"] == "insufficient"
    assert analytics["risk"]["category"] is None
    assert analytics["risk"]["score"] is None
    assert analytics["risk"]["data_status"] == "insufficient"
    assert analytics["recommendations"] == []


def test_published_marks_are_normalized_and_pending_marks_do_not_lower_average():
    today = date.today()
    analytics = calculate_student_analytics(
        [
            subject(
                published_assessments=3,
                pending_assessments=1,
                graded_assessments=(
                    AssessmentObservation(today - timedelta(days=4), 8, 10),
                    AssessmentObservation(today - timedelta(days=2), 45, 50),
                ),
            )
        ],
        AnalyticsRules(),
    )

    assert analytics["assessment"]["graded_assessment_count"] == 2
    assert analytics["assessment"]["pending_assessment_count"] == 1
    assert analytics["assessment"]["average_percentage"] == 85
    assert analytics["subjects"][0]["assessment"]["average_score"] == 26.5


def test_risk_score_and_recommendations_include_exact_subject_reasons():
    today = date.today()
    observations = tuple(
        AssessmentObservation(today - timedelta(days=days), score, 100)
        for days, score in ((12, 80), (9, 60), (6, 40), (3, 20))
    )
    analytics = calculate_student_analytics(
        [
            subject(
                attendance_sessions=4,
                attendance_recorded=4,
                attendance_present=2,
                attendance_absent=2,
                published_assessments=4,
                graded_assessments=observations,
            )
        ],
        AnalyticsRules(),
    )

    assert analytics["risk"]["score"] == 80
    assert analytics["risk"]["category"] == "high"
    assert {reason["code"] for reason in analytics["risk"]["reasons"]} == {
        "low_attendance",
        "low_assessment_performance",
        "declining_performance",
    }
    assert analytics["trend"]["direction"] == "declining"
    assert {item["kind"] for item in analytics["recommendations"]} == {
        "attendance",
        "assessment_performance",
        "declining_trend",
    }
    assert all(item["reason"] for item in analytics["recommendations"])


def test_trend_requires_enough_assessments_and_distinct_dates():
    today = date.today()
    same_day = tuple(AssessmentObservation(today, score, 100) for score in (90, 70, 50, 30))
    too_few = tuple(
        AssessmentObservation(today - timedelta(days=days), 90 - days, 100)
        for days in (1, 2, 3)
    )

    assert calculate_student_analytics(
        [subject(published_assessments=4, graded_assessments=same_day)], AnalyticsRules()
    )["trend"] is None
    assert calculate_student_analytics(
        [subject(published_assessments=3, graded_assessments=too_few)], AnalyticsRules()
    )["trend"] is None


def test_rule_thresholds_are_configurable():
    analytics = calculate_student_analytics(
        [subject(attendance_sessions=3, attendance_recorded=3, attendance_present=2, attendance_absent=1)],
        AnalyticsRules(attendance_threshold=70, attendance_risk_points=45, high_risk_score=45),
    )

    assert analytics["risk"]["score"] == 45
    assert analytics["risk"]["category"] == "high"


def test_attendance_recommendation_respects_completed_enrollment():
    analytics = calculate_student_analytics(
        [
            subject(
                is_currently_enrolled=False,
                attendance_sessions=4,
                attendance_recorded=4,
                attendance_present=1,
                attendance_absent=3,
            )
        ],
        AnalyticsRules(),
    )

    recommendation = next(item for item in analytics["recommendations"] if item["kind"] == "attendance")
    assert "completed subject CS101" in recommendation["recommendation"]
