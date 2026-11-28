// The public REST API (API Gateway): fixtures routes proxy to the Fixtures Service through a VPC link
// v2 and the internal ALB; scoring routes go straight into the SQS FIFO queue (no compute in the
// path); standings and brackets are read from DynamoDB directly. WAF and throttling protect it.
import { CfnOutput, Duration, Stack, StackProps } from "aws-cdk-lib";
import * as apigw from "aws-cdk-lib/aws-apigateway";
import * as apigwv2 from "aws-cdk-lib/aws-apigatewayv2";
import * as cognito from "aws-cdk-lib/aws-cognito";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as elbv2 from "aws-cdk-lib/aws-elasticloadbalancingv2";
import * as iam from "aws-cdk-lib/aws-iam";
import * as logs from "aws-cdk-lib/aws-logs";
import * as wafv2 from "aws-cdk-lib/aws-wafv2";
import * as ssm from "aws-cdk-lib/aws-ssm";
import { Construct } from "constructs";
import type { DataStack } from "./data-stack";
import { API_URL_PARAMETER, nodeFunction, type IntegrationStack } from "./integration-stack";

export interface ApiStackProps extends StackProps {
  vpc: ec2.IVpc;
  data: DataStack;
  integration: IntegrationStack;
  userPool: cognito.IUserPool;
  userPoolClient: cognito.IUserPoolClient;
  alb: elbv2.IApplicationLoadBalancer;
}

/** Request bodies are validated against these before anything reaches SQS. */
const SCHEMAS = {
  event: {
    type: apigw.JsonSchemaType.OBJECT,
    required: ["eventId", "type", "side"],
    additionalProperties: false,
    properties: {
      eventId: { type: apigw.JsonSchemaType.STRING, pattern: "^[A-Za-z0-9_-]{8,64}$" },
      type: { type: apigw.JsonSchemaType.STRING, enum: ["goal", "own_goal", "free_throw", "field_goal", "three_pointer", "yellow_card", "red_card", "foul", "substitution"] },
      side: { type: apigw.JsonSchemaType.STRING, enum: ["home", "away"] },
      minute: { type: apigw.JsonSchemaType.INTEGER, minimum: 0, maximum: 200 },
      player: { type: apigw.JsonSchemaType.STRING, pattern: "^[0-9a-f-]{36}$" },
    },
  },
  period: {
    type: apigw.JsonSchemaType.OBJECT,
    required: ["action"],
    additionalProperties: false,
    properties: { action: { type: apigw.JsonSchemaType.STRING, enum: ["end_period", "start_period"] } },
  },
  penalties: {
    type: apigw.JsonSchemaType.OBJECT,
    required: ["homePens", "awayPens"],
    additionalProperties: false,
    properties: {
      homePens: { type: apigw.JsonSchemaType.INTEGER, minimum: 0, maximum: 50 },
      awayPens: { type: apigw.JsonSchemaType.INTEGER, minimum: 0, maximum: 50 },
    },
  },
  verify: {
    type: apigw.JsonSchemaType.OBJECT,
    required: ["decision"],
    additionalProperties: false,
    properties: { decision: { type: apigw.JsonSchemaType.STRING, enum: ["approve", "dispute"] } },
  },
} satisfies Record<string, apigw.JsonSchema>;

// VTL for the scoring routes. The client's validated JSON goes in the message body unchanged; the
// trusted fields (ids from the path, the caller from the authorizer, the time) go in SQS message
// attributes, which the Scoring Service lets override anything in the body. Path ids are reduced to
// digits. No JSON is assembled from strings here.
function sendMessage(kind: string, dedup: string, action?: string): string {
  const attrs: [string, string, string][] = [
    ["kind", "String", kind],
    ["tournamentId", "String", "$tid"],
    ["matchId", "String", "$mid"],
    ["recordedBy", "String", "$util.urlEncode($context.authorizer.userId)"],
    ["recordedAt", "Number", "$context.requestTimeEpoch"],
  ];
  if (action) attrs.push(["action", "String", action]);
  const attrParams = attrs
    .map(([name, type, value], i) => `MessageAttribute.${i + 1}.Name=${name}&MessageAttribute.${i + 1}.Value.DataType=${type}&MessageAttribute.${i + 1}.Value.StringValue=${value}`)
    .join("&");
  return `#set($tid = $input.params('tid').replaceAll('[^0-9]', ''))
#set($mid = $input.params('mid').replaceAll('[^0-9]', ''))
#if("$!input.body" == "")#set($body = '{}')#else#set($body = $input.body)#end
Action=SendMessage&MessageGroupId=$mid&MessageDeduplicationId=${dedup}&MessageBody=$util.urlEncode($body)&${attrParams}`;
}

export class ApiStack extends Stack {
  readonly api: apigw.RestApi;

  constructor(scope: Construct, id: string, props: ApiStackProps) {
    super(scope, id, props);
    const { data, integration } = props;

    const accessLogs = new logs.LogGroup(this, "AccessLogs", { retention: logs.RetentionDays.TWO_WEEKS });
    this.api = new apigw.RestApi(this, "Api", {
      restApiName: "matchday-api",
      deployOptions: {
        stageName: "prod",
        tracingEnabled: true,
        metricsEnabled: true,
        throttlingRateLimit: 200,
        throttlingBurstLimit: 400,
        accessLogDestination: new apigw.LogGroupLogDestination(accessLogs),
        accessLogFormat: apigw.AccessLogFormat.jsonWithStandardFields(),
      },
      defaultCorsPreflightOptions: { allowOrigins: apigw.Cors.ALL_ORIGINS, allowHeaders: ["Authorization", "Content-Type"] },
      // New accounts have no API Gateway logging role; this creates it once (kept when the stack is destroyed).
      cloudWatchRole: true,
    });

    // Errors from API Gateway itself (401 from the authorizer, 400 from validation) carry CORS headers too.
    for (const type of [apigw.ResponseType.DEFAULT_4XX, apigw.ResponseType.DEFAULT_5XX]) {
      this.api.addGatewayResponse(`Cors${type.responseType}`, { type, responseHeaders: { "Access-Control-Allow-Origin": "'*'" } });
    }

    // ---- Authorizer: Cognito token + per-tournament roles from RDS -------------------------
    const authorizerSg = new ec2.SecurityGroup(this, "AuthorizerSg", { vpc: props.vpc, description: "Lambda authorizer" });
    data.allowDbFrom(this, authorizerSg, "Lambda authorizer");
    const authorizerFn = nodeFunction(this, "Authorizer", "authorizer.ts", {
      vpc: props.vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      securityGroups: [authorizerSg],
      environment: {
        USER_POOL_ID: props.userPool.userPoolId,
        USER_POOL_CLIENT_ID: props.userPoolClient.userPoolClientId,
        DB_SECRET_ARN: data.db.secret!.secretArn,
      },
    });
    data.db.secret!.grantRead(authorizerFn);
    const authorizer = new apigw.TokenAuthorizer(this, "Roles", {
      handler: authorizerFn,
      resultsCacheTtl: Duration.minutes(5),
      identitySource: apigw.IdentitySource.header("Authorization"),
    });
    const authed: apigw.MethodOptions = { authorizer, authorizationType: apigw.AuthorizationType.CUSTOM };

    // ---- Fixtures Service through VPC link v2 → internal ALB --------------------------------
    const vpcLink = new apigwv2.VpcLink(this, "VpcLinkV2", { vpc: props.vpc, subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS } });
    const albUrl = `http://${props.alb.loadBalancerDnsName}`;
    const proxyTo = (resource: apigw.IResource, method: string, backendPath: string, withUser: boolean, pathParams: string[] = []) => {
      const requestParameters: Record<string, string> = {};
      for (const p of pathParams) requestParameters[`integration.request.path.${p}`] = `method.request.path.${p}`;
      if (withUser) requestParameters["integration.request.header.x-user-id"] = "context.authorizer.userId";
      const m = resource.addMethod(
        method,
        new apigw.Integration({
          type: apigw.IntegrationType.HTTP_PROXY,
          integrationHttpMethod: method,
          uri: `${albUrl}${backendPath}`,
          options: { requestParameters, timeout: Duration.seconds(10) },
        }),
        {
          ...(withUser ? authed : {}),
          requestParameters: Object.fromEntries(pathParams.map((p) => [`method.request.path.${p}`, true])),
        },
      );
      // REST APIs reach an ALB through a VPC link v2 by naming the link and the load balancer.
      const cfn = m.node.defaultChild as apigw.CfnMethod;
      cfn.addPropertyOverride("Integration.ConnectionType", "VPC_LINK");
      cfn.addPropertyOverride("Integration.ConnectionId", vpcLink.vpcLinkId);
      cfn.addPropertyOverride("Integration.IntegrationTarget", props.alb.loadBalancerArn);
      return m;
    };

    const root = this.api.root;
    proxyTo(root.addResource("time"), "GET", "/time", false);
    const tournaments = root.addResource("tournaments");
    proxyTo(tournaments, "GET", "/tournaments", false);
    proxyTo(tournaments, "POST", "/tournaments", true);
    proxyTo(tournaments.addResource("import"), "POST", "/tournaments/import", true);
    const t = tournaments.addResource("{tid}");
    proxyTo(t, "GET", "/tournaments/{tid}", false, ["tid"]);
    proxyTo(t, "PATCH", "/tournaments/{tid}", true, ["tid"]);
    proxyTo(t, "DELETE", "/tournaments/{tid}", true, ["tid"]);
    proxyTo(t.addResource("snapshot"), "GET", "/tournaments/{tid}/snapshot", false, ["tid"]);
    proxyTo(t.addResource("members"), "POST", "/tournaments/{tid}/members", true, ["tid"]);
    const fixtures = t.addResource("fixtures");
    proxyTo(fixtures, "GET", "/tournaments/{tid}/fixtures", false, ["tid"]);
    proxyTo(fixtures, "POST", "/tournaments/{tid}/fixtures", true, ["tid"]);
    const teams = t.addResource("teams");
    proxyTo(teams, "POST", "/tournaments/{tid}/teams", true, ["tid"]);
    proxyTo(teams.addResource("{teamId}").addResource("follow"), "POST", "/tournaments/{tid}/teams/{teamId}/follow", false, ["tid", "teamId"]);

    // ---- Scoring routes: API Gateway → SQS FIFO directly --------------------------------------
    const sqsRole = new iam.Role(this, "ApiToSqs", { assumedBy: new iam.ServicePrincipal("apigateway.amazonaws.com") });
    integration.queue.grantSendMessages(sqsRole);
    const validator = new apigw.RequestValidator(this, "BodyValidator", { restApi: this.api, validateRequestBody: true, validateRequestParameters: true });
    const cors = { "method.response.header.Access-Control-Allow-Origin": "'*'" };
    const corsDeclared = { "method.response.header.Access-Control-Allow-Origin": true };
    const accepted = [{ statusCode: "202", responseParameters: cors, responseTemplates: { "application/json": `{"accepted": true, "requestId": "$context.requestId"}` } }];

    const toQueue = (resource: apigw.IResource, template: string, schema?: apigw.JsonSchema, schemaName?: string) =>
      resource.addMethod(
        "POST",
        new apigw.AwsIntegration({
          service: "sqs",
          path: `${this.account}/${integration.queue.queueName}`,
          integrationHttpMethod: "POST",
          options: {
            credentialsRole: sqsRole,
            passthroughBehavior: apigw.PassthroughBehavior.NEVER,
            requestParameters: { "integration.request.header.Content-Type": "'application/x-www-form-urlencoded'" },
            requestTemplates: { "application/json": template },
            integrationResponses: accepted,
          },
        }),
        {
          ...authed,
          requestValidator: validator,
          requestModels: schema ? { "application/json": this.api.addModel(schemaName!, { contentType: "application/json", schema }) } : undefined,
          methodResponses: [{ statusCode: "202", responseParameters: corsDeclared }],
        },
      );

    const match = t.addResource("matches").addResource("{mid}");
    toQueue(match.addResource("events"), sendMessage("event", "$input.path('$.eventId')"), SCHEMAS.event, "ScoreEvent");
    toQueue(match.addResource("start"), sendMessage("lifecycle", "$context.requestId", "start"));
    toQueue(match.addResource("period"), sendMessage("lifecycle", "$context.requestId"), SCHEMAS.period, "Period");
    toQueue(match.addResource("penalties"), sendMessage("lifecycle", "$context.requestId", "set_penalties"), SCHEMAS.penalties, "Penalties");
    toQueue(match.addResource("end"), sendMessage("lifecycle", "$context.requestId", "end"));
    toQueue(match.addResource("verify"), sendMessage("verify", "$context.requestId"), SCHEMAS.verify, "Verify");

    // ---- Standings and brackets: API Gateway → DynamoDB Query --------------------------------
    const readRole = new iam.Role(this, "ApiToDynamo", { assumedBy: new iam.ServicePrincipal("apigateway.amazonaws.com") });
    data.standings.grantReadData(readRole);
    data.brackets.grantReadData(readRole);
    const query = (resource: apigw.IResource, tableName: string, pk: string, params: string[]) =>
      resource.addMethod(
        "GET",
        new apigw.AwsIntegration({
          service: "dynamodb",
          action: "Query",
          options: {
            credentialsRole: readRole,
            passthroughBehavior: apigw.PassthroughBehavior.NEVER,
            requestTemplates: {
              "application/json": JSON.stringify({ TableName: tableName, KeyConditionExpression: "pk = :pk", ExpressionAttributeValues: { ":pk": { S: pk } } }),
            },
            integrationResponses: [{
              statusCode: "200",
              responseParameters: cors,
              responseTemplates: {
                // DynamoDB's typed JSON, returned as the raw items; the web app reads them with a small unmarshaller.
                "application/json": `{"items": $input.json('$.Items'), "count": $input.json('$.Count')}`,
              },
            }],
          },
        }),
        { methodResponses: [{ statusCode: "200", responseParameters: corsDeclared }], requestParameters: Object.fromEntries(params.map((p) => [`method.request.path.${p}`, true])) },
      );
    query(t.addResource("standings").addResource("{sport}"), data.standings.tableName, "$input.params('tid')#$input.params('sport')", ["tid", "sport"]);
    query(t.addResource("brackets"), data.brackets.tableName, "$input.params('tid')", ["tid"]);

    // ---- WAF: managed rules and a rate limit on writes --------------------------------------
    const waf = new wafv2.CfnWebACL(this, "ApiWaf", {
      scope: "REGIONAL",
      defaultAction: { allow: {} },
      visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: "matchday-api", sampledRequestsEnabled: true },
      rules: [
        {
          name: "AWSManagedCommon", priority: 0, overrideAction: { none: {} },
          // The 8 KB body limit would block tournament imports (the CST seed is 25 KB): count it instead.
          // Scoring bodies are still checked by API Gateway request models.
          statement: { managedRuleGroupStatement: { vendorName: "AWS", name: "AWSManagedRulesCommonRuleSet", ruleActionOverrides: [{ name: "SizeRestrictions_BODY", actionToUse: { count: {} } }] } },
          visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: "common", sampledRequestsEnabled: true },
        },
        {
          // 100 write requests per 5 minutes per IP is far above one scorekeeper's pace.
          name: "WriteRateLimit", priority: 1, action: { block: {} },
          statement: {
            rateBasedStatement: {
              limit: 100, aggregateKeyType: "IP", evaluationWindowSec: 300,
              scopeDownStatement: { notStatement: { statement: { byteMatchStatement: { fieldToMatch: { method: {} }, positionalConstraint: "EXACTLY", searchString: "GET", textTransformations: [{ priority: 0, type: "NONE" }] } } } },
            },
          },
          visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: "write-rate", sampledRequestsEnabled: true },
        },
      ],
    });
    new wafv2.CfnWebACLAssociation(this, "ApiWafAssociation", { webAclArn: waf.attrArn, resourceArn: this.api.deploymentStage.stageArn });

    new CfnOutput(this, "ApiUrl", { value: this.api.url });
    // The Notifier (Integration stack, deployed earlier) reads this to put team names in emails.
    new ssm.StringParameter(this, "ApiUrlParameter", { parameterName: API_URL_PARAMETER, stringValue: this.api.url });
  }
}
