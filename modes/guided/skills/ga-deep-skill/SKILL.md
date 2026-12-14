---
name: ga-deep-skill
description: Design and verify progressive deep-skill workshop games (programming, systems, languages, hardware) powered by real compiler/test witnesses and an animated in-world toy stage instead of arcade mortality rollouts.
---

# Deep-skill workshop games (`mode: "deep-skill"`)

Use this skill when building a progressive learning workshop — such as teaching a programming language, systems concept, or real toolchain — where mastery is witnessed by real compilers, interpreters, or test suites rather than random-agent win/loss rollouts.

## Core design principles

1. **Toy box first, never a dry tutorial webpage.**
   Every concept beat must inhabit an illustrated, animated world stage (`>=54%` of the desktop viewport) paired with a generous, expandable code/control tray (`46%–58%`). Code edits drive live physical props, gauges, characters, and telemetry on stage — never just console text or multiple-choice cards.
2. **Progressive toy unlocks (`10–15` minute beats).**
   Introduce at most `1–2` new concepts per beat (`pedagogy.maxNewConceptsPerBeat`). Start with a tiny working toy, unlock one new workshop mechanism per beat, and carry prior toys forward into a capstone scene.
3. **Celebrate curiosity with extreme-value comedy.**
   When a beginner enters `99999`, `-50`, or an empty string, do not silently clamp or show a sterile error banner. React in-world with playful, safe physical comedy (spinning dials, popping springs, dramatic sparks) paired with a clear hint on how to steer back into range.
4. **Real compiler/test witnesses via loopback runners.**
   Do not fake compilation in regex when a real toolchain is available locally. Declare `runners.<id>` in `ga.json` pointing strictly to a local loopback service (`http://127.0.0.1:<port>/...` or `http://localhost:<port>/...`) so the browser posts JSON to same-origin `POST /_ga-runner/<id>` while preserving strict `connect-src 'self'` CSP.

## Manifest contract (`ga.json`)

```json
{
  "mode": "deep-skill",
  "template": "code-workshop",
  "pedagogy": {
    "progressiveUnlock": true,
    "witnessCommand": "npm test",
    "maxNewConceptsPerBeat": 2
  },
  "runners": {
    "compiler": {
      "upstream": "http://127.0.0.1:4310/run",
      "timeoutMs": 15000
    }
  }
}
```

## Concept & flow gates (`ga next`)

In `mode: "deep-skill"`, the Stepper/Reader forced-move veto is lifted for guided concept-discovery beats so beginners can explore one concept cleanly before combining mechanics. In exchange, every passing concept must prove:

- **Knowledge in the rules (`2/2`):** Real domain laws or compiler/test witnesses govern the outcome.
- **In-world toy consequences:** Every beat names a concrete toy, a normal world reaction, and an extreme-value reaction quoted in `design/concept.md` (dry tutorial webpages and static quiz pages remain vetoed).

## Verification (`ga verify --profile deep-skill`)

Run `ga verify <dir> --profile deep-skill` (or set `"mode": "deep-skill"` in `ga.json`):

- **Kept active:** All visual, craft, feel, accessibility, and localization suites (`launch`, `render`, `input`, `controls`, `restart`, `art`, `anim`, `feel`, `world`, `life`, `a11y`, `readability`, `i18n`, `assets`, `audio`, `copy`).
- **Copy thresholds:** Relaxed for complete beginner explanations (up to 24 declared terms, 25% term density, 65 alphabetic words / 110 CJK characters per sentence) while still rejecting broken/missing titles, subtitles, or unexplained terms.
- **Marked `NOT_APPLICABLE`:** Arcade random-mortality rollout suites (`outcome`, `difficulty`, `dominance`, `groundTruth`, `env`, `mastery`, `notext`), replaced by your real `pedagogy.witnessCommand`.
