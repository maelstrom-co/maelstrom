# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

People building apps: developers and product teams shipping an application that already has (or will have) its own screens, components, and actions. They are often wary of chat boxes bolted on the side and of generated UI that does not look or behave like their app. The job the site serves: get them interested enough to try Maelstrom as a new way of building app interfaces.

## Product Purpose

Maelstrom is an open-source toolkit for building intent-driven apps. The team decides which parts of their existing UI (Vessels) and which actions the AI may use. An end user then says or types what they want, for example asking to see two views together and to change something in one of them, and the app arranges those views and runs the action in place, where the user can keep working with it directly. The team no longer has to predict and hand-build every combination of screens.

Success for the site: a builder understands the paradigm shift and tries it. Building with it (agent setup prompt, skills, React starter) and the zero-install Playground carry equal weight.

## Positioning

Maelstrom arranges; it does not invent. The AI only places, sizes, and drives screens the team already built, through actions the team declared, and the Engine validates every response at runtime. The result stays fast and still feels like the team's own app, unlike chat sidebars (which only describe) or generative UI (which invents throwaway widgets).

## Operating Context

- Builders evaluate it by reading the landing page and docs (docs.maelstrom-ai.co), running the scripted demos, the hosted bring-your-own-key Playground (demo.maelstrom-ai.co), the React starter, or the agent onboarding prompt / agent skills.
- End users of Maelstrom-built apps interact by voice or text through the same submit path.

## Capabilities and Constraints

- Voice and text are equal inputs and share one path. Voice is the more striking capability to show ("wow" moment); text must never read as second-class, and voice must never be scoped out.
- Terminology: Vessel, Variant, Action, Instance, Chart, Engine, planner, intent.
- Open source, MIT licensed, 0.x (API may change before 1.0). React bindings today (`@maelstrom-co/react`); core client is framework-independent.
- Application-owned provider credentials stay server-side; the Playground uses a visitor-owned key held in memory.
- No hosted or paid offering is presented: the unmounted "Maelstrom Cloud" section and waitlist stay off the landing page, and the site makes no pricing or hosted-service claims.

## Brand Commitments

- Name "Maelstrom" in prose; wordmark lowercase "maelstrom". Existing logo, mark, and lockups in `public/assets/brand/` are binding; usage rules on `/brand/` (`src/pages/brand/index.astro`).
- Existing core colors (Maelstrom Blue `#0091FF`, near-black `#050810` / `#0B1220`) are the base to design around; accompanying colors may change.
- Voice of the copy: plain, developer-facing, and deliberately honest (scripted demos are labeled scripted; sample data is labeled illustrative).

## Evidence on Hand

- Two in-browser scripted demos built on the real `@maelstrom-co/react` (`src/islands/hero/HeroDemo.tsx`, `src/islands/demo/LiveDemo.tsx`).
- Hosted BYOK Playground (source `apps/demo`), React starter (github.com/maelstrom-co/react-starter), agent onboarding prompt and skills.
- 26s overview video with captions (`media/maelstrom-overview.mp4`, `public/videos/maelstrom-overview.vtt`).
- Tested code examples (`src/examples/how-it-works/`).
- Live GitHub star count; GitHub, npm, Discord, X links; blog posts in `src/content/blog/`.
- Absent: testimonials, customer logos, case studies, usage numbers, benchmarks. Do not fabricate any.

## Market Context

Maelstrom speaks to builders drawn to AI and generative UI, while staying distinct from its current state: no chat bolted beside the app, no invented widgets, the team's own screens doing the work.

## Product Principles

1. Show, don't claim: the paradigm is proven by watching real components rearrange and act, not by adjectives.
2. The team's app stays the team's app: never imply Maelstrom generates UI.
3. Voice and text are one path; lead with voice's wow without demoting text.
4. Honest about stage: label scripted demos, sample data, and 0.x status.
