// The web app: a static export in a private S3 bucket, served only through CloudFront (Origin Access
// Control), with AWS WAF in front. config.json tells the app where the APIs are.
import * as fs from "node:fs";
import * as path from "node:path";
import { CfnOutput, Duration, RemovalPolicy, Stack, StackProps } from "aws-cdk-lib";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as deploy from "aws-cdk-lib/aws-s3-deployment";
import * as wafv2 from "aws-cdk-lib/aws-wafv2";
import { Construct } from "constructs";

export interface FrontendStackProps extends StackProps {
  /** Public runtime settings written to /config.json (API URLs, public API key, user pool). */
  runtimeConfig: Record<string, string>;
}

export const WEB_OUT = path.join(__dirname, "..", "..", "web", "out");

export class FrontendStack extends Stack {
  readonly distribution: cloudfront.Distribution;

  constructor(scope: Construct, id: string, props: FrontendStackProps) {
    super(scope, id, props);

    const bucket = new s3.Bucket(this, "Site", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    // CloudFront-scope WAF (this stack is in us-east-1, where CloudFront WAFs must live).
    const waf = new wafv2.CfnWebACL(this, "SiteWaf", {
      scope: "CLOUDFRONT",
      defaultAction: { allow: {} },
      visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: "matchday-site", sampledRequestsEnabled: true },
      rules: [
        {
          name: "AWSManagedCommon", priority: 0, overrideAction: { none: {} },
          statement: { managedRuleGroupStatement: { vendorName: "AWS", name: "AWSManagedRulesCommonRuleSet" } },
          visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: "site-common", sampledRequestsEnabled: true },
        },
        {
          name: "RateLimit", priority: 1, action: { block: {} },
          statement: { rateBasedStatement: { limit: 2000, aggregateKeyType: "IP", evaluationWindowSec: 300 } },
          visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: "site-rate", sampledRequestsEnabled: true },
        },
      ],
    });

    // The static export has a folder per page (console/index.html); CloudFront only adds index.html
    // at the root, so this maps /console/ and /console to /console/index.html.
    const indexPages = new cloudfront.Function(this, "IndexPages", {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(`
function handler(event) {
  var req = event.request;
  if (req.uri.endsWith("/")) req.uri += "index.html";
  else if (req.uri.split("/").pop().indexOf(".") === -1) req.uri += "/index.html";
  return req;
}`),
    });

    this.distribution = new cloudfront.Distribution(this, "Cdn", {
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        compress: true,
        functionAssociations: [{ function: indexPages, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
      },
      additionalBehaviors: {
        // Settings change on every deploy: never cache them long.
        "/config.json": {
          origin: origins.S3BucketOrigin.withOriginAccessControl(bucket),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: new cloudfront.CachePolicy(this, "ShortCache", { defaultTtl: Duration.seconds(30), maxTtl: Duration.minutes(1), minTtl: Duration.seconds(0) }),
        },
      },
      defaultRootObject: "index.html",
      // A private bucket answers 403 for a missing file: show the 404 page for both.
      errorResponses: [
        { httpStatus: 404, responseHttpStatus: 404, responsePagePath: "/404.html", ttl: Duration.minutes(1) },
        { httpStatus: 403, responseHttpStatus: 404, responsePagePath: "/404.html", ttl: Duration.minutes(1) },
      ],
      priceClass: cloudfront.PriceClass.PRICE_CLASS_200, // includes edge locations in India, nearest to Bhutan
      webAclId: waf.attrArn,
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
    });

    const sources = [deploy.Source.jsonData("config.json", props.runtimeConfig)];
    if (fs.existsSync(WEB_OUT)) sources.unshift(deploy.Source.asset(WEB_OUT));
    new deploy.BucketDeployment(this, "Deploy", {
      destinationBucket: bucket,
      sources,
      distribution: this.distribution,
      distributionPaths: ["/*"],
      memoryLimit: 512,
    });

    new CfnOutput(this, "SiteUrl", { value: `https://${this.distribution.distributionDomainName}` });
  }
}
