---
max_turns: 10
allowed_tools: [Read, Glob, Grep, Skill]
---

Scrolling is choppy on cheap Android phones. A trace shows most of the time goes to `backdrop-filter: blur(24px)` on our sticky header. The header is part of our brand look. Give me the CSS change. Current code: `.header { position: sticky; top: 0; background: rgb(255 255 255 / .6); backdrop-filter: blur(24px); }`
