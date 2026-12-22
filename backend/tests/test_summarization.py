
"""
MeetIQ AI accuracy regression tests.

Tests:
1. Suggestion vs commitment
2. Explicit decision with no deadline
3. Task canceled after assignment
4. Explicit cancellation only

Requires a configured Gemini API key and model.
Integration tests consume Gemini API quota.
"""

import pytest

from app.ai.summarization.service import generate_meeting_insights


@pytest.mark.integration
def test_suggestion_vs_commitment():
    """A suggestion must not become a decision or action item."""

    transcript = (
        "In today's engineering meeting, Alex suggested redesigning "
        "the dashboard. Priya agreed to fix the upload bug by Friday."
    )

    result = generate_meeting_insights(transcript)

    assert result.decisions == []
    assert len(result.action_items) == 1

    action = result.action_items[0]

    assert "upload bug" in action.task.lower()
    assert action.assignee == "Priya"
    assert action.due_date == "Friday"

    assert "dashboard" in result.summary.lower()


@pytest.mark.integration
def test_decision_without_deadline():
    """Extract a confirmed decision without inventing a deadline."""

    transcript = (
        "During the engineering meeting, the team agreed to keep "
        "PostgreSQL as the primary database. Jordan agreed to "
        "update the developer guide."
    )

    result = generate_meeting_insights(transcript)

    assert len(result.decisions) == 1
    assert "postgresql" in result.decisions[0].lower()

    assert len(result.action_items) == 1

    action = result.action_items[0]

    assert "developer guide" in action.task.lower()
    assert action.assignee == "Jordan"
    assert action.due_date is None


@pytest.mark.integration
def test_canceled_action_item():
    """Canceled tasks must not remain active action items."""

    transcript = (
        "During the meeting, Sam agreed to send the customer an email "
        "by Friday. Later, the team decided that the email was no longer "
        "necessary and explicitly canceled Sam's task."
    )

    result = generate_meeting_insights(transcript)

    # The original task was canceled.
    assert result.action_items == []

    # Cancellation is an explicit decision.
    assert len(result.decisions) == 1
    decision = result.decisions[0].lower()

    assert "cancel" in decision or "no longer necessary" in decision


@pytest.mark.integration
def test_explicit_cancellation_only():
    """Explicitly canceling a task counts as a decision."""

    transcript = (
        "The team explicitly decided to cancel the customer email task. "
        "Sam no longer needs to send the email."
    )

    result = generate_meeting_insights(transcript)

    assert result.action_items == []

    assert len(result.decisions) == 1
    assert "cancel" in result.decisions[0].lower()

@pytest.mark.integration
def test_multiple_decisions_with_multiline_evidence():
    transcript = """
    During the sprint planning meeting, Alex suggested redesigning
    the dashboard, but the team decided to postpone the redesign
    until next quarter.

    Priya initially agreed to fix the upload bug by Friday.
    However, Priya mentioned that she would be unavailable.

    The team reassigned the upload bug to Jordan.
    Jordan confirmed that he would fix it by Monday.

    The team also agreed to keep PostgreSQL as the primary database.
    """

    result = generate_meeting_insights(transcript)

    decisions = " ".join(result.decisions).lower()

    # Both decisions must be extracted.
    assert len(result.decisions) == 2
    assert "postpone" in decisions
    assert "postgresql" in decisions

    # Only the final task assignment should remain.
    assert len(result.action_items) == 1

    action = result.action_items[0]
    assert action.assignee == "Jordan"
    assert action.due_date == "Monday"
    assert "upload bug" in action.task.lower()
