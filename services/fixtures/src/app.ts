// Fixtures Service HTTP API. Reached only from API Gateway through a VPC link v2 and an internal ALB.
// API Gateway's Lambda authorizer has already checked the caller's role for write routes and passes
// the caller's Cognito user id in `x-user-id`; the service checks membership again (defence in depth).
import express, { type NextFunction, type Request, type Response } from "express";
import { CognitoIdentityProviderClient, ListUsersCommand } from "@aws-sdk/client-cognito-identity-provider";
import { SNSClient, SubscribeCommand, UnsubscribeCommand } from "@aws-sdk/client-sns";
import { SPORTS, type SportId } from "@matchday/rules";
import { config } from "./config.js";
import { query, transaction } from "./db.js";
import { publish, type MatchScheduled } from "./events.js";
import { buildSnapshot } from "./snapshot.js";
import { importTournament, type TournamentSeed } from "./import.js";
import { HttpError } from "./errors.js";

type Role = "organizer" | "scorekeeper" | "official";
const STAGES = ["group", "round_of_16", "quarter_final", "semi_final", "third_place", "final"] as const;


const cognito = new CognitoIdentityProviderClient({ region: config.region });
const sns = new SNSClient({ region: config.region });

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) =>
  fn(req, res).catch(next);

function userId(req: Request): string {
  const id = req.header("x-user-id");
  if (!id) throw new HttpError(401, "Sign in first");
  return id;
}

async function requireRole(req: Request, tournamentId: number, roles: Role[]): Promise<string> {
  const user = userId(req);
  const rows = await query<{ role: Role }>("select role from memberships where tournament_id = $1 and user_id = $2", [tournamentId, user]);
  if (!rows.some((r) => roles.includes(r.role))) throw new HttpError(403, `Needs role ${roles.join(" or ")} in this tournament`);
  return user;
}

function idParam(req: Request, name: string): number {
  const value = Number(req.params[name]);
  if (!Number.isInteger(value) || value <= 0) throw new HttpError(400, `Bad ${name}`);
  return value;
}

function text(body: Record<string, unknown>, key: string, max = 120): string {
  const v = body[key];
  if (typeof v !== "string" || !v.trim() || v.length > max) throw new HttpError(400, `${key} is required (at most ${max} characters)`);
  return v.trim();
}

type MatchRow = {
  id: number; tournament_id: number; number: number; sport: string; stage: string; group_code: string | null;
  home_team_id: number | null; away_team_id: number | null; kickoff_at: Date | string;
  home_source: string | null; home_source_group: string | null; home_source_match: number | null;
  away_source: string | null; away_source_group: string | null; away_source_match: number | null;
};

export function scheduledEvent(row: MatchRow, points: MatchScheduled["points"]): MatchScheduled {
  const source = (kind: string | null, group: string | null, matchId: number | null) => (kind ? { kind, group, matchId } : null);
  return {
    tournamentId: row.tournament_id, matchId: row.id, number: row.number, sport: row.sport,
    stage: row.stage === "group" ? "league" : "knockout", group: row.group_code,
    homeTeamId: row.home_team_id, awayTeamId: row.away_team_id,
    kickoffAt: new Date(row.kickoff_at).toISOString(),
    homeSource: source(row.home_source, row.home_source_group, row.home_source_match),
    awaySource: source(row.away_source, row.away_source_group, row.away_source_match),
    points,
  };
}

async function pointsFor(tournamentId: number, sport: string): Promise<MatchScheduled["points"]> {
  const [r] = await query<{ win: number; draw: number; loss: number }>(
    "select points_win as win, points_draw as draw, points_loss as loss from sport_rules where tournament_id = $1 and sport = $2",
    [tournamentId, sport],
  );
  if (!r) throw new HttpError(400, `This tournament has no ${sport}`);
  return r;
}

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "1mb" }));

  // The web app (CloudFront) calls the API (execute-api) from another origin.
  app.use((req, res, next) => {
    res.set("Access-Control-Allow-Origin", "*");
    if (req.method === "OPTIONS") {
      res.set("Access-Control-Allow-Headers", "Authorization, Content-Type").set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      return void res.sendStatus(204);
    }
    next();
  });

  // Structured access log (JSON lines → CloudWatch Logs via the awslogs driver).
  app.use((req, res, next) => {
    const started = process.hrtime.bigint();
    res.on("finish", () => {
      if (req.path === "/health") return;
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      console.log(JSON.stringify({ msg: "request", method: req.method, path: req.path, status: res.statusCode, ms: Math.round(ms), user: req.header("x-user-id") ?? null, traceId: req.header("x-amzn-trace-id") ?? null }));
    });
    next();
  });

  app.get("/health", wrap(async (_req, res) => {
    await query("select 1");
    res.json({ ok: true });
  }));

  // Server clock, so every phone shows the same match minute.
  app.get("/time", (_req, res) => {
    res.set("Cache-Control", "no-store").json({ now: Date.now() });
  });

  app.get("/tournaments", wrap(async (_req, res) => {
    const rows = await query(
      `select t.id, t.name, t.start_date, t.end_date, t.format, t.status, array_agg(s.sport order by s.sport) as sports
         from tournaments t left join sport_rules s on s.tournament_id = t.id
        where t.status <> 'draft' group by t.id order by t.start_date desc`,
    );
    res.json({ tournaments: rows });
  }));

  // FR1: any signed-in user can create a tournament and becomes its organizer.
  app.post("/tournaments", wrap(async (req, res) => {
    const user = userId(req);
    const body = req.body as Record<string, unknown>;
    const name = text(body, "name");
    const format = text(body, "format", 20);
    const sports = Array.isArray(body.sports) ? (body.sports as { sport: string; points?: { win: number; draw: number; loss: number } }[]) : [];
    if (!sports.length || sports.some((s) => !(s.sport in SPORTS))) throw new HttpError(400, `sports must list one or more of ${Object.keys(SPORTS).join(", ")}`);
    const id = await transaction(async (c) => {
      const t = await c.query<{ id: number }>(
        "insert into tournaments (name, organizer_id, start_date, end_date, format, timezone, status) values ($1,$2,$3,$4,$5,$6,'published') returning id",
        [name, user, body.startDate, body.endDate, format, body.timezone ?? "Asia/Thimphu"],
      );
      const tid = t.rows[0].id;
      for (const s of sports) {
        const p = s.points ?? { win: 3, draw: 1, loss: 0 };
        await c.query("insert into sport_rules values ($1,$2,$3,$4,$5)", [tid, s.sport, p.win, p.draw, p.loss]);
      }
      await c.query("insert into memberships (tournament_id, user_id, role, invited_by) values ($1,$2,'organizer',$2)", [tid, user]);
      return tid;
    });
    res.status(201).json({ id });
  }));

  // Import a whole tournament (teams + fixtures) from a seed file: how the demo tournaments are loaded.
  app.post("/tournaments/import", wrap(async (req, res) => {
    const user = userId(req);
    const { tournamentId, scheduled } = await importTournament(req.body as TournamentSeed, user);
    await publish("MatchScheduled", scheduled);
    res.status(201).json({ id: tournamentId, matches: scheduled.length });
  }));

  app.get("/tournaments/:tid", wrap(async (req, res) => {
    const tid = idParam(req, "tid");
    const [t] = await query("select id, name, start_date, end_date, format, timezone, status from tournaments where id = $1", [tid]);
    if (!t) throw new HttpError(404, "No such tournament");
    const rules = await query("select sport, points_win, points_draw, points_loss from sport_rules where tournament_id = $1", [tid]);
    res.json({ tournament: t, sports: rules });
  }));

  // The organizer edits a tournament: name and dates any time; points per result only while it
  // has no matches (each match keeps the points it was scheduled with, so standings stay consistent).
  app.patch("/tournaments/:tid", wrap(async (req, res) => {
    const tid = idParam(req, "tid");
    await requireRole(req, tid, ["organizer"]);
    const b = req.body as Record<string, unknown>;
    const date = (key: string) => {
      if (b[key] == null) return null;
      const v = String(b[key]);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new HttpError(400, `${key} must be a date like 2026-12-01`);
      return v;
    };
    const name = b.name == null ? null : text(b, "name");
    const startDate = date("startDate");
    const endDate = date("endDate");
    const points = b.points as { win?: unknown; draw?: unknown; loss?: unknown } | undefined;
    await transaction(async (c) => {
      const t = await c.query("update tournaments set name = coalesce($2, name), start_date = coalesce($3::date, start_date), end_date = coalesce($4::date, end_date) where id = $1", [tid, name, startDate, endDate]);
      if (!t.rowCount) throw new HttpError(404, "No such tournament");
      if (points) {
        const p = [points.win, points.draw, points.loss].map(Number);
        if (p.some((n) => !Number.isInteger(n) || n < 0 || n > 10)) throw new HttpError(400, "Points must be whole numbers from 0 to 10");
        const { rows } = await c.query<{ n: string }>("select count(*) as n from matches where tournament_id = $1", [tid]);
        if (Number(rows[0].n) > 0) throw new HttpError(409, "Points can't change once matches are scheduled");
        await c.query("update sport_rules set points_win = $2, points_draw = $3, points_loss = $4 where tournament_id = $1", [tid, ...p]);
      }
    });
    res.json({ id: tid, updated: true });
  }));

  // The organizer removes a tournament: its teams, matches, staff and followers go with it
  // (foreign keys cascade), and followers' email subscriptions are cancelled first.
  app.delete("/tournaments/:tid", wrap(async (req, res) => {
    const tid = idParam(req, "tid");
    await requireRole(req, tid, ["organizer"]);
    const subs = await query<{ subscription_arn: string | null }>(
      "select f.subscription_arn from follows f join teams t on t.id = f.team_id where t.tournament_id = $1", [tid]);
    for (const { subscription_arn: arn } of subs) {
      // Unconfirmed subscriptions have no ARN yet ("pending confirmation"): nothing to cancel.
      if (!arn || !arn.startsWith("arn:")) continue;
      try {
        await sns.send(new UnsubscribeCommand({ SubscriptionArn: arn }));
      } catch {
        // Already gone: carry on removing the tournament.
      }
    }
    const { rowCount } = await transaction((c) => c.query("delete from tournaments where id = $1", [tid]));
    if (!rowCount) throw new HttpError(404, "No such tournament");
    res.json({ id: tid, deleted: true });
  }));

  // FR11: the organizer invites staff by email; their access is limited to this tournament.
  app.post("/tournaments/:tid/members", wrap(async (req, res) => {
    const tid = idParam(req, "tid");
    const organizer = await requireRole(req, tid, ["organizer"]);
    const body = req.body as Record<string, unknown>;
    const role = text(body, "role", 20) as Role;
    if (!["scorekeeper", "official", "organizer"].includes(role)) throw new HttpError(400, "role must be scorekeeper, official or organizer");
    let member = typeof body.userId === "string" ? body.userId : null;
    if (!member) {
      const email = text(body, "email", 254).toLowerCase();
      if (!config.userPoolId) throw new HttpError(400, "Give userId (no user pool configured locally)");
      const found = await cognito.send(new ListUsersCommand({ UserPoolId: config.userPoolId, Filter: `email = "${email.replace(/"/g, "")}"`, Limit: 1 }));
      member = found.Users?.[0]?.Attributes?.find((a) => a.Name === "sub")?.Value ?? null;
      if (!member) throw new HttpError(404, "No account with that email: ask them to sign up first");
    }
    await query(
      "insert into memberships (tournament_id, user_id, role, invited_by) values ($1,$2,$3,$4) on conflict do nothing",
      [tid, member, role, organizer],
    );
    res.status(201).json({ tournamentId: tid, userId: member, role });
  }));

  app.post("/tournaments/:tid/teams", wrap(async (req, res) => {
    const tid = idParam(req, "tid");
    await requireRole(req, tid, ["organizer"]);
    const body = req.body as Record<string, unknown>;
    const sport = text(body, "sport", 20) as SportId;
    if (!(sport in SPORTS)) throw new HttpError(400, "Unknown sport");
    const [row] = await query<{ id: number }>(
      "insert into teams (tournament_id, sport, code, name, group_code) values ($1,$2,$3,$4,$5) returning id",
      [tid, sport, text(body, "code", 8).toUpperCase(), text(body, "name"), body.group ?? null],
    );
    res.status(201).json({ id: row.id });
  }));

  app.get("/tournaments/:tid/fixtures", wrap(async (req, res) => {
    const tid = idParam(req, "tid");
    const rows = await query("select * from matches where tournament_id = $1 order by kickoff_at, number", [tid]);
    res.json({ fixtures: rows });
  }));

  app.post("/tournaments/:tid/fixtures", wrap(async (req, res) => {
    const tid = idParam(req, "tid");
    await requireRole(req, tid, ["organizer"]);
    const b = req.body as Record<string, unknown>;
    const stage = (b.stage ?? "group") as string;
    if (!STAGES.includes(stage as (typeof STAGES)[number])) throw new HttpError(400, "Unknown stage");
    const sport = text(b, "sport", 20);
    const points = await pointsFor(tid, sport);
    const [row] = await query<MatchRow>(
      `insert into matches (tournament_id, number, sport, stage, group_code, home_team_id, away_team_id, kickoff_at, notes)
       values ($1, coalesce($2, (select coalesce(max(number), 0) + 1 from matches where tournament_id = $1)), $3, $4, $5, $6, $7, $8, $9)
       returning *`,
      [tid, b.number ?? null, sport, stage, b.group ?? null, b.homeTeamId ?? null, b.awayTeamId ?? null, text(b, "kickoffAt", 40), b.notes ?? null],
    );
    await publish("MatchScheduled", [scheduledEvent(row, points)]);
    res.status(201).json({ id: row.id });
  }));

  // Everything the public screens need except live state (which AppSync serves from DynamoDB).
  app.get("/tournaments/:tid/snapshot", wrap(async (req, res) => {
    const snapshot = await buildSnapshot(idParam(req, "tid"));
    if (!snapshot) throw new HttpError(404, "No such tournament");
    // CloudFront / API Gateway may cache this briefly: fixtures change rarely, scores come live.
    res.set("Cache-Control", "public, max-age=5").json(snapshot);
  }));

  // FR8: a fan follows a team; SNS sends them reminders and results for that team only.
  app.post("/tournaments/:tid/teams/:teamId/follow", wrap(async (req, res) => {
    const tid = idParam(req, "tid");
    const teamId = idParam(req, "teamId");
    const email = text(req.body as Record<string, unknown>, "email", 254).toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, "That email doesn't look right");
    const [team] = await query("select id from teams where id = $1 and tournament_id = $2", [teamId, tid]);
    if (!team) throw new HttpError(404, "No such team");
    let arn: string | null = null;
    if (config.alertsTopicArn) {
      const sub = await sns.send(
        new SubscribeCommand({
          TopicArn: config.alertsTopicArn, Protocol: "email", Endpoint: email, ReturnSubscriptionArn: true,
          Attributes: { FilterPolicy: JSON.stringify({ teamId: [String(teamId)] }) },
        }),
      );
      arn = sub.SubscriptionArn ?? null;
    }
    await query("insert into follows (team_id, email, subscription_arn) values ($1,$2,$3) on conflict (team_id, email) do update set subscription_arn = excluded.subscription_arn", [teamId, email, arn]);
    res.status(201).json({ ok: true, confirm: "Check your email to confirm the subscription" });
  }));

  // Membership lookup for the Lambda authorizer (it can also read RDS directly).
  app.get("/users/:userId/memberships", wrap(async (req, res) => {
    const rows = await query("select tournament_id, role from memberships where user_id = $1", [req.params.userId]);
    res.json({ memberships: rows });
  }));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    const pgErr = err as { code?: string; detail?: string };
    if (pgErr.code === "23505") return res.status(409).json({ error: pgErr.detail ?? "Already exists" });
    if (pgErr.code === "23503" || pgErr.code === "23514" || pgErr.code === "22007") return res.status(400).json({ error: pgErr.detail ?? "Invalid value" });
    console.error(JSON.stringify({ msg: "unhandled error", error: String(err) }));
    res.status(500).json({ error: "Something went wrong" });
  });

  return app;
}
