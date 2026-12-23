## Integration with Existing Workflows

### With /orchestrate Command

- **User types `/orchestrate`**: Explicit orchestration mode
- **AI detects complex task**: Auto-invoke orchestrator (same result)

**Difference**: User doesn't need to know the command exists.

### With Socratic Gate

- **Auto-routing does NOT bypass Socratic Gate**
- If task is unclear, still ask questions first
- Then route to appropriate agent

### With ZENKIT.mdc Rules

- **Priority**: ZENKIT.mdc rules > intelligent-routing
- If ZENKIT.mdc specifies explicit routing, follow it
- Intelligent routing is the DEFAULT when no explicit rule exists

