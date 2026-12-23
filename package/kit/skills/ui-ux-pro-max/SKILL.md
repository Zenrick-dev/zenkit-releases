---
name: ui-ux-pro-max
description: Native UI/UX design intelligence skill with design-system generation, style/palette/typography search, and stack-specific implementation guidance.
when_to_use: "When the user asks to design, improve, review, modernize, or implement UI/UX for web/mobile screens and components. Use for layout, visual hierarchy, colors, typography, interaction polish, and responsive refinements."
allowed-tools: Read, Write, Edit, Glob, Grep, Bash
version: 1.0.0
---

# UI/UX Pro Max (Native Skill)

Use this skill to apply the `ui-ux-pro-max` workflow as a first-class native skill in Cursor.

## Source of truth

- Workflow reference: `.cursor/workflows/ui-ux-pro-max.md`
- Runtime engine: `.cursor/.shared/ui-ux-pro-max/scripts/search.py`

If this skill and workflow diverge, prioritize the workflow file and keep this skill updated.

---

## Prerequisites

Verify Python availability before running searches:

```bash
python3 --version || python --version
```

If Python is unavailable on Windows:

```powershell
winget install Python.Python.3.12
```

---

## Mandatory execution flow

For any UI/UX request, follow this sequence:

1. **Classify request**
   - Product type (SaaS, dashboard, CRM, landing, e-commerce, etc.)
   - Industry/context
   - Desired style keywords (minimal, premium, playful, dark, etc.)
   - Target stack (if not provided, default to `html-tailwind`)

2. **Generate design system first (required)**

```bash
python3 .cursor/.shared/ui-ux-pro-max/scripts/search.py "<product_type> <industry> <keywords>" --design-system -p "<Project Name>"
```

3. **Optional persistence for cross-session consistency**

```bash
python3 .cursor/.shared/ui-ux-pro-max/scripts/search.py "<query>" --design-system --persist -p "<Project Name>"
```

With page overrides:

```bash
python3 .cursor/.shared/ui-ux-pro-max/scripts/search.py "<query>" --design-system --persist -p "<Project Name>" --page "<page-name>"
```

4. **Supplementary domain searches (as needed)**

```bash
python3 .cursor/.shared/ui-ux-pro-max/scripts/search.py "<keyword>" --domain <domain> [-n <max_results>]
```

Domains:
- `product`, `style`, `typography`, `color`, `landing`, `chart`, `ux`, `react`, `web`, `prompt`

5. **Stack-specific guidance**

```bash
python3 .cursor/.shared/ui-ux-pro-max/scripts/search.py "<keyword>" --stack <stack>
```

Stacks:
- `html-tailwind` (default), `react`, `nextjs`, `vue`, `svelte`, `swiftui`, `react-native`, `flutter`, `shadcn`, `jetpack-compose`

6. **Implement and validate**
   - Apply design tokens, spacing system, hierarchy, and interaction feedback.
   - Ensure responsive behavior and accessibility states.
   - Run project lint/type/build checks after changes.

---

## Core quality guardrails

- No emoji as UI icon; use SVG icon sets consistently.
- Clear hover/focus states without layout shift.
- High contrast in light mode text and borders.
- Respect `prefers-reduced-motion`.
- Keep component spacing and container widths consistent.

---

## Recommended command templates

### Full design-system (default terminal format)

```bash
python3 .cursor/.shared/ui-ux-pro-max/scripts/search.py "crm dashboard support operations modern professional" --design-system -p "SaaS Dashboard"
```

### Markdown output

```bash
python3 .cursor/.shared/ui-ux-pro-max/scripts/search.py "crm dashboard support operations modern professional" --design-system -f markdown -p "SaaS Dashboard"
```

### UX deep dive

```bash
python3 .cursor/.shared/ui-ux-pro-max/scripts/search.py "animation accessibility focus states loading feedback" --domain ux
```

### React stack recommendations

```bash
python3 .cursor/.shared/ui-ux-pro-max/scripts/search.py "layout responsive forms stateful lists" --stack react
```

---

## Integration note

This skill is intentionally thin and operational. It delegates detailed design intelligence to:
- `.cursor/workflows/ui-ux-pro-max.md`
- `.cursor/.shared/ui-ux-pro-max/*`

Keep these paths stable so Cursor can use `ui-ux-pro-max` natively through this skill.
