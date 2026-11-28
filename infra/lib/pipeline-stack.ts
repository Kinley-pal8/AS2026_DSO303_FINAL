// CI/CD: GitHub (CodeStar connection) → CodeBuild (tests, images, ECR scan) → manual approval →
// CodeDeploy blue/green for the Fixtures Service and an ECS rolling update for the Scoring Service.
import { Duration, Stack, StackProps } from "aws-cdk-lib";
import * as codebuild from "aws-cdk-lib/aws-codebuild";
import * as codedeploy from "aws-cdk-lib/aws-codedeploy";
import * as codepipeline from "aws-cdk-lib/aws-codepipeline";
import * as cpactions from "aws-cdk-lib/aws-codepipeline-actions";
import * as ecr from "aws-cdk-lib/aws-ecr";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as iam from "aws-cdk-lib/aws-iam";
import { Construct } from "constructs";

export interface PipelineStackProps extends StackProps {
  connectionArn: string;
  owner: string;
  repo: string;
  branch: string;
  fixturesRepo: ecr.IRepository;
  scoringRepo: ecr.IRepository;
  deploymentGroup: codedeploy.IEcsDeploymentGroup;
  scoringService: ecs.IBaseService;
}

export class PipelineStack extends Stack {
  constructor(scope: Construct, id: string, props: PipelineStackProps) {
    super(scope, id, props);

    const source = new codepipeline.Artifact("Source");
    const built = new codepipeline.Artifact("Built");

    const build = new codebuild.PipelineProject(this, "Build", {
      projectName: "matchday-build",
      buildSpec: codebuild.BuildSpec.fromSourceFilename("pipeline/buildspec.yml"),
      environment: { buildImage: codebuild.LinuxBuildImage.STANDARD_7_0, privileged: true, computeType: codebuild.ComputeType.SMALL },
      environmentVariables: {
        FIXTURES_REPO: { value: props.fixturesRepo.repositoryUri },
        SCORING_REPO: { value: props.scoringRepo.repositoryUri },
        ECR_REGISTRY: { value: `${this.account}.dkr.ecr.${this.region}.amazonaws.com` },
        TASK_FAMILY: { value: "matchday-fixtures" },
      },
      timeout: Duration.minutes(30),
      cache: codebuild.Cache.local(codebuild.LocalCacheMode.DOCKER_LAYER, codebuild.LocalCacheMode.SOURCE),
    });
    props.fixturesRepo.grantPullPush(build);
    props.scoringRepo.grantPullPush(build);
    props.fixturesRepo.grantRead(build);
    build.addToRolePolicy(new iam.PolicyStatement({ actions: ["ecr:DescribeImageScanFindings", "ecs:DescribeTaskDefinition"], resources: ["*"] }));

    new codepipeline.Pipeline(this, "Pipeline", {
      pipelineName: "matchday",
      pipelineType: codepipeline.PipelineType.V2,
      restartExecutionOnUpdate: false,
      stages: [
        {
          stageName: "Source",
          actions: [new cpactions.CodeStarConnectionsSourceAction({ actionName: "GitHub", connectionArn: props.connectionArn, owner: props.owner, repo: props.repo, branch: props.branch, output: source })],
        },
        { stageName: "Build", actions: [new cpactions.CodeBuildAction({ actionName: "TestAndBuildImages", project: build, input: source, outputs: [built] })] },
        { stageName: "Approve", actions: [new cpactions.ManualApprovalAction({ actionName: "TeamLeadApproval", additionalInformation: "Check the build report and ECR scan before production." })] },
        {
          stageName: "Deploy",
          actions: [
            new cpactions.CodeDeployEcsDeployAction({
              actionName: "FixturesBlueGreen",
              deploymentGroup: props.deploymentGroup,
              taskDefinitionTemplateInput: built,
              appSpecTemplateInput: built,
              containerImageInputs: [{ input: built, taskDefinitionPlaceholder: "IMAGE1_NAME" }],
            }),
            new cpactions.EcsDeployAction({ actionName: "ScoringRollingUpdate", service: props.scoringService, imageFile: built.atPath("scoringImageDefinitions.json") }),
          ],
        },
      ],
    });
  }
}
