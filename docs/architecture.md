# Architecture

## Live score path

```mermaid
sequenceDiagram
  participant S as Scorekeeper (phone)
  participant G as API Gateway
  participant A as Lambda authorizer
  participant Q as SQS score-events.fifo
  participant K as Scoring Service (EKS)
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
      APPa[App subnet: ECS task · EKS node · ALB · VPC link ENI · authorizer λ]
      DATAa[Data subnet: RDS primary]
    end
    subgraph AZb["AZ b"]
      PUBb[Public subnet]
      APPb[App subnet: ECS task · EKS node · ALB]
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
| Conditional writes on `version` | Two pods or a retried message can never apply a change twice |
| Only the Scoring Service writes MatchState | Lambdas ask it to place bracket teams (`assign` command) instead of writing its table |
| Standings computed again from all confirmed results | Idempotent: a retried Points Calculator gives the same table |
| Static web app + AppSync | No web servers to run; one subscription per screen keeps a tournament live |
| Fixtures in RDS, live state in DynamoDB | Relational data with constraints vs. millisecond writes at burst (database per service) |

## What came from the CST app

The public screens (`web/src/components`, `web/src/lib/tournament.ts`, team names and logos) are the
CST app's, unchanged apart from: data loading (`tournament-provider.tsx`, `tournament-data.tsx`,
`lib/live/*`) and the rule that unverified results stay out of the standings. The CST admin console
and its Supabase back end were not carried over.
