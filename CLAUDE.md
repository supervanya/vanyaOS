@AGENTS.md

## Claude Code

Claude Code hooks (`.claude/settings.json`) do much the same inside a session: every edited file is formatted, and JS/TS files are linted, on the spot. Ending a turn with uncommitted changes runs the format check, lint and app typecheck, but not knip or the `.claude/hooks` typecheck, so a clean stop doesn't mean `bun run check` passes. When a hook reports errors, fix them — don't work around the hook.

`/triage` takes a raw dump of notes and files them as properly labeled issues. Use it rather than filing them ad hoc — it keeps the taxonomy consistent.
