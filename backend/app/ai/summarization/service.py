
"""
AI meeting summarization service using Google Gemini.
"""

import os

from dotenv import load_dotenv
from google import genai
from google.genai import types
from pydantic import BaseModel, Field

load_dotenv()

GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.1-flash-lite")


class ActionItem(BaseModel):
    task: str
    assignee: str | None = None
    due_date: str | None = None


class MeetingInsights(BaseModel):
    summary: str
    key_points: list[str] = Field(default_factory=list)
    decisions: list[str] = Field(default_factory=list)
    action_items: list[ActionItem] = Field(default_factory=list)


class ExtractedDecision(BaseModel):
    decision: str
    evidence: str


class DecisionExtraction(BaseModel):
    decisions: list[ExtractedDecision] = Field(default_factory=list)


class ExtractedActionItem(BaseModel):
    task: str
    assignee: str | None = None
    due_date: str | None = None
    evidence: str


class ActionItemExtraction(BaseModel):
    action_items: list[ExtractedActionItem] = Field(default_factory=list)


def call_gemini(prompt: str, schema: type[BaseModel]) -> BaseModel:
    """Generate and validate structured JSON using Gemini."""

    api_key = os.getenv("GEMINI_API_KEY")

    if not api_key:
        raise RuntimeError("GEMINI_API_KEY is missing")

    client = genai.Client(api_key=api_key)

    try:
        response = client.models.generate_content(
            model=GEMINI_MODEL,
            contents=prompt,
            config=types.GenerateContentConfig(
                temperature=0,
                response_mime_type="application/json",
                response_schema=schema,
            ),
        )

        if not response.text:
            raise ValueError("Gemini returned an empty response")

        return schema.model_validate_json(response.text)

    finally:
        client.close()


def extract_meeting_decisions(transcript: str) -> list[str]:
    """Extract explicitly confirmed decisions with evidence."""

    prompt = f"""
You are a meeting decision extraction system.

Extract every explicitly confirmed decision from the transcript.

A decision includes:
- An agreed choice or approved plan.
- A confirmed selection between alternatives.
- An explicit decision to cancel, reject, or stop something.
- A confirmed decision to keep an existing approach.

RULES:
- Suggestions and proposals are NOT decisions unless accepted.
- An individual's task commitment is not automatically a team decision.
- Include decisions even if mentioned alongside action items.
- Do not omit cancellation decisions.
- For each decision, provide an exact supporting quote.
- Evidence must be copied verbatim from the transcript.
- If there are no explicit decisions, return an empty list.
- Never invent decisions or supporting evidence.
DECISION VS ACTION ITEM CLASSIFICATION:
- A decision is a confirmed choice about project direction,
  scope, priorities, technology, or whether work proceeds.
- Assigning or reassigning a task to a person is an
  action-item update, not a separate meeting decision.
- Changes to task ownership or deadlines belong under
  action items, not decisions.
- Do not classify task reassignment as a decision unless
  the transcript explicitly establishes a separate
  project-level decision.

TRANSCRIPT:
{transcript}
"""

    extracted = call_gemini(prompt, DecisionExtraction)

    valid_decisions = []
    normalized_transcript = " ".join(transcript.split())

    for item in extracted.decisions:
        evidence = " ".join(item.evidence.split())
        decision = item.decision.strip()

        if (
            evidence
            and decision
            and evidence in normalized_transcript
        ):
            valid_decisions.append(decision)

    return valid_decisions


def extract_meeting_action_items(transcript: str) -> list[ActionItem]:
    """Extract active tasks with supporting evidence."""

    prompt = f"""
You are an accurate meeting action-item extraction system.

Extract only active, explicitly committed action items.

RULES:
- Extract tasks someone explicitly agreed to perform,
  was clearly assigned, or the team explicitly committed to.
- Suggestions and possible tasks are NOT action items.
- If a task was canceled, do not return it.
- If reassigned, return only the final assignment.
- If a deadline changed, return only the latest deadline.
- Do not invent tasks, assignees, or deadlines.
- Use null for unknown assignees or deadlines.
- Return each active task only once.
- Include an exact supporting quote from the transcript.
- The quote must support the task and final assignment.
- If no active action items exist, return an empty list.

ASSIGNEE EXTRACTION:
- Identify who explicitly agreed to perform each task.
- If a person says they will perform a task, that person is the assignee.
- If the transcript says "[Name] agreed to [task]",
  the assignee is [Name].
- If reassigned, use only the final assignee.
- Never return null when the responsible person is explicitly named.
- Use null only when the assignee cannot be identified.

DEADLINE EXTRACTION:
- Extract deadlines only when explicitly mentioned.
- If no deadline is stated, return null.
- Never invent deadlines.

EVIDENCE:
- Copy an exact continuous quote from the transcript.
- Do not paraphrase evidence.
- For reassignments, use evidence supporting the final state.

TRANSCRIPT:
{transcript}
"""

    extracted = call_gemini(prompt, ActionItemExtraction)

    valid_actions = []
    normalized_transcript = " ".join(transcript.split())

    for item in extracted.action_items:
        evidence = " ".join(item.evidence.split())

        if not evidence or evidence not in normalized_transcript:
            continue

        if not item.task.strip():
            continue

        valid_actions.append(
            ActionItem(
                task=item.task.strip(),
                assignee=item.assignee,
                due_date=item.due_date,
            )
        )

    return valid_actions


def generate_meeting_insights(transcript: str) -> MeetingInsights:
    """Generate structured insights from a meeting transcript."""

    if not transcript.strip():
        raise ValueError("Cannot summarize an empty transcript")

    prompt = f"""
You are an accurate meeting information extraction system.

Your job is to extract facts from the meeting transcript.
Accuracy is more important than producing many results.

SUMMARY:
- Write a concise, factual summary.
- Describe what was discussed and agreed.
- Do not present suggestions as approved plans.

KEY POINTS:
- Extract important topics, proposals, concerns, and updates.
- Clearly distinguish suggestions from commitments.
- Do not invent information.

DECISIONS:
- Extract only explicitly confirmed decisions.
- Suggestions and proposals are NOT decisions unless accepted.
- Do not infer decisions from action items.
- Include explicit decisions to cancel, reject, stop,
  postpone, or discontinue something.
- If no decisions exist, return an empty list.

ACTION ITEMS:
- Extract only explicitly committed or assigned tasks.
- Suggestions are NOT action items.
- Exclude canceled or rejected tasks.
- Use the final assignee after reassignment.
- Include deadlines only when explicitly stated.
- Never invent names or deadlines.
- Use null for unknown information.

GENERAL RULES:
- Use only facts supported by the transcript.
- Never invent information.
- Prefer empty lists over unsupported claims.

TRANSCRIPT:
{transcript}
"""

    insights = call_gemini(prompt, MeetingInsights)

    # Use focused extraction with evidence validation.
    insights.action_items = extract_meeting_action_items(transcript)
    insights.decisions = extract_meeting_decisions(transcript)

    return insights
