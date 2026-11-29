# Kubernetes manifests (EKS design, not deployed)

The proposal ran the Scoring Service on Amazon EKS. On 28 Nov 2026 it moved to ECS Fargate (see
"Changes from the proposal" in [docs/report.md](../docs/report.md)): EKS would roughly double the running cost
(control plane and worker nodes, about USD 0.15 an hour), and fewer moving parts made the demo more
reliable. The container image and code are the same on both platforms.

These manifests are the EKS design, kept so the service can move back to Kubernetes later:

| File | What | ECS equivalent in use |
|---|---|---|
| `scoring/deployment.yaml` | 2 replicas, rolling update with no downtime, liveness (`/healthz`) and readiness (`/ready`) probes, non-root read-only container | ECS service: 2 tasks, health check on `/ready`, read-only root filesystem, rolling deploy with automatic rollback |
| `scoring/hpa.yaml` | HorizontalPodAutoscaler: 2-6 pods at 60% CPU | ECS service auto scaling: 2-6 tasks at 60% CPU |
| `scoring/hpa.yaml` (second document) | PodDisruptionBudget: at least 1 pod during node drains | ECS keeps at least 50% of tasks healthy during deploys |

On EKS the pods would get AWS access from their service account (IAM Roles for Service Accounts) and
the `${...}` values would be filled in with `envsubst` from the deployed stacks' outputs:

```bash
export SCORING_IMAGE=<account>.dkr.ecr.us-east-1.amazonaws.com/matchday/scoring:latest AWS_REGION_NAME=us-east-1
export QUEUE_URL=... APPSYNC_URL=... EVENT_BUS_NAME=matchday MATCH_STATE_TABLE=MatchState MATCH_EVENTS_TABLE=MatchEvents
for f in k8s/scoring/*.yaml; do envsubst < "$f" | kubectl apply -f -; done
```
