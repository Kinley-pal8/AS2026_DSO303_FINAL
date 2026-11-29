# MatchDay Live in Cloud Architecture Lab

The deployed architecture, ready to open in the course simulator
([norbutlepcha25/cloud-architecture-lab](https://github.com/norbutlepcha25/cloud-architecture-lab)).

| File | What |
| --- | --- |
| `matchday-live-workspace.json` | Open it in the simulator: **Export → Upload JSON** |
| `matchday-live-reference.json` | The same diagram as a reference; copy it into the simulator's `src/data/references/` to list it under **References** |
| `matchday-live-design.png` | The diagram: account, VPC (2 AZs) with public, private app and private data subnets, 35 components |
| `matchday-live-simulation.png` | A simulated goal: Users → WAF → API Gateway (authorizer) → SQS FIFO → Scoring Service, HTTP 202 in 63 ms, all 7 steps OK |

## Run it

1. Open the simulator (or run it: `npm install`, `npm run dev`), then **Open the lab**.
2. **Export → Upload JSON** → choose `matchday-live-workspace.json`.
3. **Send Request** (the scenario is preset: `POST /tournaments/1/matches/52/events`).

Checked against the simulator's own rules on 29 Nov 2026: the architecture validator reports 0
findings, and its reference, validation and engine test suites (80 tests) pass with this diagram
included.

## Modelling notes

- The Lambda authorizer is drawn as an *authorization* step on API Gateway, so the request continues
  to SQS, as on AWS.
- The Scoring Service consumes SQS (a non-critical, asynchronous `Message` link), like the simulator's
  own event-driven reference; the client gets 202 once the message is queued.
- IAM roles on the Fixtures and Scoring services and the Lambdas mirror the CDK grants.
- The simulator's `$/mo` figure is its own always-on list-price estimate, not the project's bill
  (about USD 0.14 an hour while deployed, see `docs/status.md`).
