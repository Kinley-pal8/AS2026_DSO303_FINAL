// Data that outlives compute: RDS PostgreSQL (Fixtures Service) and the DynamoDB tables (Scoring
// Service, Lambdas, AppSync), all encrypted with one customer-managed KMS key.
import { Duration, RemovalPolicy, Stack, StackProps } from "aws-cdk-lib";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as kms from "aws-cdk-lib/aws-kms";
import * as rds from "aws-cdk-lib/aws-rds";
import { Construct } from "constructs";

export interface DataStackProps extends StackProps {
  vpc: ec2.IVpc;
  /** Single AZ while building (cost); Multi-AZ for production. */
  multiAz: boolean;
}

export class DataStack extends Stack {
  readonly key: kms.Key;
  readonly db: rds.DatabaseInstance;
  readonly dbSecurityGroup: ec2.SecurityGroup;
  readonly matchState: dynamodb.TableV2;
  readonly matchEvents: dynamodb.TableV2;
  readonly standings: dynamodb.TableV2;
  readonly brackets: dynamodb.TableV2;

  constructor(scope: Construct, id: string, props: DataStackProps) {
    super(scope, id, props);

    this.key = new kms.Key(this, "DataKey", {
      alias: "alias/matchday-data",
      enableKeyRotation: true,
      description: "MatchDay Live: RDS, DynamoDB, SQS and SNS encryption at rest",
      removalPolicy: RemovalPolicy.DESTROY,
    });

    this.dbSecurityGroup = new ec2.SecurityGroup(this, "DbSg", { vpc: props.vpc, description: "RDS: PostgreSQL from the Fixtures Service and the authorizer only", allowAllOutbound: false });

    this.db = new rds.DatabaseInstance(this, "Fixtures", {
      engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_16 }),
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.MICRO),
      vpc: props.vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroups: [this.dbSecurityGroup],
      databaseName: "matchday",
      // Generated password kept in Secrets Manager; services read it at start-up.
      credentials: rds.Credentials.fromGeneratedSecret("matchday", { secretName: "matchday/rds" }),
      multiAz: props.multiAz,
      allocatedStorage: 20,
      storageEncrypted: true,
      storageEncryptionKey: this.key,
      backupRetention: Duration.days(1),
      deletionProtection: false,
      removalPolicy: RemovalPolicy.SNAPSHOT,
      cloudwatchLogsExports: ["postgresql"],
    });
    // The rotation function needs Secrets Manager, so it runs in the app subnets (NAT), not the data ones.
    this.db.addRotationSingleUser({ automaticallyAfter: Duration.days(30), vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS } });

    const table = (name: string, sortKey?: string) =>
      new dynamodb.TableV2(this, name, {
        tableName: name,
        partitionKey: { name: "pk", type: dynamodb.AttributeType.STRING },
        sortKey: sortKey ? { name: sortKey, type: dynamodb.AttributeType.STRING } : undefined,
        billing: dynamodb.Billing.onDemand(),
        encryption: dynamodb.TableEncryptionV2.customerManagedKey(this.key),
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        removalPolicy: RemovalPolicy.DESTROY,
      });

    this.matchState = table("MatchState");
    this.matchState.addGlobalSecondaryIndex({ indexName: "byTournament", partitionKey: { name: "tournamentId", type: dynamodb.AttributeType.STRING }, sortKey: { name: "matchId", type: dynamodb.AttributeType.STRING } });
    this.matchEvents = table("MatchEvents", "sk");
    this.matchEvents.addGlobalSecondaryIndex({ indexName: "byTournament", partitionKey: { name: "tournamentId", type: dynamodb.AttributeType.STRING }, sortKey: { name: "sk", type: dynamodb.AttributeType.STRING } });
    this.standings = table("Standings", "sk");
    this.brackets = table("Brackets", "sk");
  }

  /**
   * Lets a security group reach PostgreSQL (port 5432 only). The rule is created in the caller's
   * stack, so the data stack never depends on compute (it must outlive it).
   */
  allowDbFrom(scope: Construct, peer: ec2.ISecurityGroup, description: string) {
    new ec2.CfnSecurityGroupIngress(scope, `DbFrom${peer.node.id}`, {
      groupId: this.dbSecurityGroup.securityGroupId,
      sourceSecurityGroupId: peer.securityGroupId,
      ipProtocol: "tcp",
      fromPort: 5432,
      toPort: 5432,
      description,
    });
  }
}
