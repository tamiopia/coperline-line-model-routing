# References — Copperline Router (TRP2 Week 1)

Aliases match the Week 1 brief where one exists. Use these aliases in SOURCES.md, DESIGN.md and CLAIMS.md.

## Program documents (Google Drive)

- **Week 1 brief:** https://docs.google.com/document/d/1jN0K7cnK_Dl5Hf1Frg0Z6ULxT2phZUtd-Wlo1GI7Dxg
- **Interim brief:** https://docs.google.com/document/d/146QrjFYbXO2lkjyM84nEe7hzN2JbUxOl1VpiKQpd7t8
- **Final brief + rubric:** https://docs.google.com/document/d/1oVZg6Ht9IUQW7t57pdPRaD3J2yZXUogVxVaNzrAe1e8
- **Curriculum (The Gym):** https://docs.google.com/document/d/1fKHEtpNscJIjsKqr8FuW_atXfTmTYGwo8aG-rAtQV6g

## Pi

- **Pi site:** https://pi.dev
- **Pi docs:** https://pi.dev/docs/latest
- **Pi extensions** (setModel, model_select, before_provider_request, compaction events): https://docs.pi.dev/latest/extensions
- **Pi providers** (API key env vars, OpenRouter): https://pi.dev/docs/latest/providers
- **Pi model catalog** (ids, context limits, prices): https://pi.dev/models
- **Pi source:** https://github.com/earendil-works/pi (moved from badlogic/pi-mono; old `@mariozechner/*` packages deprecated)
- **pi-jev-router:** https://pi.dev/packages/pi-jev-router?name=jev (v0.5.0, MIT, once-per-session routing)
- Install: `npm install -g --ignore-scripts @earendil-works/pi-coding-agent` (Node ≥ 22.19)

## Evaluation

- **Harbor agents:** https://docs.harborframework.com/agents/pre-integrated-agents (agent name `pi`; `harbor run -t <task> -a pi -m <provider/model>`; generic `--ak` / `--ae` flags)
- **Harbor SWE-rebench dataset:** https://hub.harborframework.com/datasets/swe-rebench/swe-rebench-leaderboard/latest
- **SWE-rebench 2025:** https://arxiv.org/abs/2505.20411
- **SWE-bench Verified retirement 2026:** https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/

## Prompt caching and prices

- **Prompt caching prices A (Anthropic):** https://platform.claude.com/en/docs/build-with-claude/prompt-caching
  - Write 1.25× (5-min TTL), 2× (1-h TTL); read 0.1× (0.05× on Opus 5.5 / Sonnet 5.5); TTL 5 min default, refreshed on use, measured from request start; effort and thinking changes invalidate the messages level.
- **Prompt caching prices B (OpenAI):** https://developers.openai.com/api/docs/guides/prompt-caching.md
  - GPT-5.6+: read 0.1× (0.05× some GPT-6.x), write 1.25× (30 min) / 2.5× (12 h); `reasoning.effort` can change the prefix; `configuration_update` keeps it on GPT-6+.
- **OpenRouter prompt caching:** https://openrouter.ai/docs/guides/features/prompt-caching (`session_id` sticky routing; `cached_tokens`, `cache_write_tokens`)
- **Gateway free-tier limits:** https://openrouter.ai/docs/api-reference/limits (free: 20 req/min; 50/day under 10 credits purchased, 1,000/day at ≥ 10)

## Routers and results cited in the brief

- **Auto routers:** https://openrouter.ai/blog/announcements/auto-and-auto-code-routers/
- **LangChain router:** https://www.langchain.com/blog/how-to-build-a-model-router-in-the-harness
- **LiteLLM Auto Router:** https://docs.litellm.ai/docs/auto_router/feature_history.md
- **Routing in the harness 2026 (Factory):** https://factory.com/news/model-routing-belongs-in-the-harness
- **Jev injection report 2026:** https://www.pulumi.com/blog/route-every-claude-code-message-to-the-right-model-with-jev/
- **TwinRouterBench 2026:** https://arxiv.org/html/2605.18859v1
- **Scrouting 2026:** https://arxiv.org/pdf/2608.04804
- **HarnessTax 2026:** https://arena.ai/blog/coding-agents-harness-tax
- **RunPane:** https://runpane.com/what-is-a-harness-router
- **T3 Code:** https://github.com/pingdotgg/t3code

## Method

- **Brier 1950:** https://doi.org/10.1175/1520-0493(1950)078%3C0001:VOFEIT%3E2.0.CO;2
- **Böckeler 2025:** https://martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html
- **Kapur 2026b:** https://www.sonarsource.com/resources/library/what-is-an-agentic-software-factory/
- **Osmani Factory Model 2026:** https://addyosmani.com/blog/factory-model/
