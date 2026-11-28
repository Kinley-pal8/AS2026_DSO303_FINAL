// One VPC across 2 Availability Zones: public subnets (NAT gateway only), private app subnets
// (internal ALB, ECS tasks, EKS nodes, VPC Lambdas) and isolated data subnets (RDS).
import { Stack, StackProps, RemovalPolicy } from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as logs from "aws-cdk-lib/aws-logs";
import { Construct } from "constructs";

export interface NetworkStackProps extends StackProps {
  /** Interface endpoints for SQS and ECR (about USD 0.06/hour): off by default during the build. */
  interfaceEndpoints: boolean;
}

export class NetworkStack extends Stack {
  readonly vpc: ec2.Vpc;

  constructor(scope: Construct, id: string, props: NetworkStackProps) {
    super(scope, id, props);

    this.vpc = new ec2.Vpc(this, "Vpc", {
      maxAzs: 2,
      natGateways: 1, // one shared NAT, not one per AZ (cost)
      subnetConfiguration: [
        { name: "public", subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: "app", subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 22 },
        { name: "data", subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
      // Free gateway endpoints keep DynamoDB and S3 traffic off the NAT gateway.
      gatewayEndpoints: {
        DynamoDb: { service: ec2.GatewayVpcEndpointAwsService.DYNAMODB },
        S3: { service: ec2.GatewayVpcEndpointAwsService.S3 },
      },
    });

    if (props.interfaceEndpoints) {
      for (const [name, service] of [
        ["Sqs", ec2.InterfaceVpcEndpointAwsService.SQS],
        ["EcrApi", ec2.InterfaceVpcEndpointAwsService.ECR],
        ["EcrDocker", ec2.InterfaceVpcEndpointAwsService.ECR_DOCKER],
      ] as const) {
        this.vpc.addInterfaceEndpoint(name, { service, subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS } });
      }
    }

    // A subnet-level guard: the data subnets accept only PostgreSQL from inside the VPC.
    const dataAcl = new ec2.NetworkAcl(this, "DataAcl", { vpc: this.vpc, subnetSelection: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED } });
    dataAcl.addEntry("PostgresIn", { ruleNumber: 100, cidr: ec2.AclCidr.ipv4(this.vpc.vpcCidrBlock), traffic: ec2.AclTraffic.tcpPort(5432), direction: ec2.TrafficDirection.INGRESS });
    dataAcl.addEntry("EphemeralOut", { ruleNumber: 100, cidr: ec2.AclCidr.ipv4(this.vpc.vpcCidrBlock), traffic: ec2.AclTraffic.tcpPortRange(1024, 65535), direction: ec2.TrafficDirection.EGRESS });

    this.vpc.addFlowLog("FlowLogs", {
      destination: ec2.FlowLogDestination.toCloudWatchLogs(
        new logs.LogGroup(this, "FlowLogGroup", { retention: logs.RetentionDays.TWO_WEEKS, removalPolicy: RemovalPolicy.DESTROY }),
      ),
      trafficType: ec2.FlowLogTrafficType.REJECT,
    });
  }
}
