# Architecture

## Live score path

```mermaid
sequenceDiagram
  participant S as Scorekeeper (phone)
  participant G as API Gateway
  participant A as Lambda authorizer
  participant Q as SQS score-events.fifo
  participant K as Scoring Service (ECS Fargate)
  participant D as DynamoDB
  participant P as AppSync
  participant F as Fans' screens
  S->>G: POST /tournaments/1/matches/52/events
  G->>A: token (cached 5 min)
  A-->>G: policy for this user's tournaments
  G->>Q: SendMessage (group = match 52)
  G-->>S: 202 accepted
  K->>Q: ReceiveMessage (long poll)
  K->>D: TransactWrite event + state (if version unchanged)
  K->>P: publishChange (SigV4)
  P-->>F: onChange(tournamentId) over WebSocket
```

## Result verification (Step Functions)

```mermaid
stateDiagram-v2
  [*] --> AskOfficialToVerify: MatchEnded (EventBridge)
  AskOfficialToVerify --> WaitForOfficial: SNS staff topic
  WaitForOfficial --> AlertOrganizer: no decision in 30 min
  AlertOrganizer --> WaitForOfficial
  WaitForOfficial --> Approved?: Scoring Service sends task success
  Approved? --> LeagueOrKnockout: approve
  Approved? --> PublishResultDisputed: dispute
  LeagueOrKnockout --> UpdateStandings: league
  LeagueOrKnockout --> AdvanceBracket: knockout
  UpdateStandings --> PublishResultConfirmed
  AdvanceBracket --> PublishResultConfirmed
  PublishResultConfirmed --> [*]
  PublishResultDisputed --> [*]
```

`WaitForOfficial` sends an `await_verification` message with the task token into the match's own
SQS group, so the Scoring Service, the only writer of match state, stores it. The official's
`verify` command arrives through the same queue; the service marks the match confirmed, then calls
`SendTaskSuccess`. Every Lambda step retries 3 times with backoff, then alerts the team.

## Network layout (VPC, 2 Availability Zones)

```mermaid
flowchart TB
  Internet((Internet)) --> CF[CloudFront + WAF] --> S3[(S3 web app)]
  Internet --> APIGW[API Gateway + WAF]
  Internet --> APPSYNC[AppSync]
  subgraph VPC["VPC 10.0.0.0/16 · us-east-1"]
    subgraph AZa["AZ a"]
      PUBa[Public subnet: NAT gateway]
      APPa[App subnet: ECS tasks · ALB · VPC link ENI · authorizer λ]
      DATAa[Data subnet: RDS primary]
    end
    subgraph AZb["AZ b"]
      PUBb[Public subnet]
      APPb[App subnet: ECS tasks · ALB]
      DATAb[Data subnet: RDS standby when Multi-AZ]
    end
    GW[Gateway endpoints: DynamoDB, S3]
  end
  APIGW -->|VPC link v2| APPa
  APPa -->|5432 only from Fixtures SG and authorizer SG| DATAa
  APPa --> PUBa -->|outbound only| Internet
  APPa --> GW
  APPb --> GW
```

Security groups: the ALB accepts port 80 from inside the VPC only; Fixtures tasks accept 8080 from the
ALB only; RDS accepts 5432 from the Fixtures Service and the authorizer only. The data subnets have
no route to the internet and a network ACL that allows only PostgreSQL from the VPC. Rejected
traffic is logged by VPC Flow Logs.

## Design decisions

| Decision | Why |
|---|---|
| API Gateway → SQS directly for scoring | No compute in the write path; nothing is lost if the Scoring Service restarts (NFR3) |
| Trusted fields as SQS message attributes | API Gateway never assembles JSON from strings; clients cannot set tournament, user or time |
| One FIFO group per match | Commands for a match apply in order; matches run in parallel |
| Conditional writes on `version` | Two tasks or a retried message can never apply a change twice |
| Only the Scoring Service writes MatchState | Lambdas ask it to place bracket teams (`assign` command) instead of writing its table |
| Standings computed again from all confirmed results | Idempotent: a retried Points Calculator gives the same table |
| Static web app + AppSync | No web servers to run; one subscription per screen keeps a tournament live |
| Fixtures in RDS, live state in DynamoDB | Relational data with constraints vs. millisecond writes at burst (database per service) |
| Scoring on ECS Fargate, not EKS (changed 28 Nov) | Same image and autoscaling (2-6) for about half the cost and fewer moving parts; the Kubernetes manifests stay in `k8s/` |
| ECS rolling deploys with automatic rollback | CodeDeploy blue/green is not offered on the free-plan account; the deployment circuit breaker rolls back failed tasks |
| One deployment, many tournaments | Each tournament has its own link (`/?t=<id>`); the home page at `/` lists them all |
| Authorizer decisions cached 5 minutes per token | Fewer database reads; after creating a tournament the console fetches a fresh token (refresh token) so the new role counts at once |

## Web app

A static Next.js export on S3 behind CloudFront. It holds no data: `/config.json` tells it where the
REST API, AppSync and Cognito are. A CloudFront Function maps folder paths (`/console/`) to their
`index.html`.

| Address | Shows |
|---|---|
| `/` | The MatchDay Live home page: every tournament (on now, upcoming, finished) |
| `/?t=<id>`, `/matches/`, `/groups/`, `/knockouts/` | One tournament's live page, matches, group tables and bracket. The chosen tournament is remembered for the browser tab; the Live tab and logo keep `?t=` so a refresh stays put |
| `/console/` | Staff sign-in (Cognito). Without a tournament: the tournaments dashboard (share links, edit, remove) and Run a tournament. With `?t=<id>`: scoring and verification for that tournament |

Organizer-made knockout matches get bracket labels (SF1, SF2, FINAL…) in kickoff order when the data
loads, so the knockouts page places them; imported tournaments carry their own labels and advance
teams automatically (Bracket Updater). CST tournaments (and local mode) keep the Silver Jubilee
logo, artwork, sponsors, team logos and intro; every other tournament uses the MatchDay Live logo and
a generated banner. Laptops (1024 px and wider) get tabs in the header and two-column layouts;
phones keep the single column and bottom tab bar.

## What came from the CST app

The public screens (`web/src/components`, `web/src/lib/tournament.ts`, team names and logos) are the
CST app's. Changes: data loading (`tournament-provider.tsx`, `tournament-data.tsx`, `lib/live/*`),
the rule that unverified results stay out of the standings, the laptop layout, showing only the
groups and knockout rounds a tournament uses, and keeping the CST branding to CST tournaments. New:
the home page (`components/home`), the staff console's dashboard and organizer tools
(`app/console`), and the follow-a-team form (`components/match-sheet/follow-team.tsx`). The CST admin
console and its Supabase back end were not carried over.
