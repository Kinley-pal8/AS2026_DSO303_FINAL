// Container images for both services. Kept in their own stack so destroying compute between work
// sessions keeps the images.
import { Duration, RemovalPolicy, Stack, StackProps } from "aws-cdk-lib";
import * as ecr from "aws-cdk-lib/aws-ecr";
import { Construct } from "constructs";

export class RegistryStack extends Stack {
  readonly fixtures: ecr.Repository;
  readonly scoring: ecr.Repository;

  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);
    const repo = (name: string) =>
      new ecr.Repository(this, name, {
        repositoryName: `matchday/${name.toLowerCase()}`,
        imageScanOnPush: true, // ECR image scanning in the Build stage
        imageTagMutability: ecr.TagMutability.MUTABLE, // "latest" moves; commit tags never reused
        encryption: ecr.RepositoryEncryption.KMS,
        lifecycleRules: [{ description: "Keep the last 15 images", maxImageCount: 15 }, { tagStatus: ecr.TagStatus.UNTAGGED, maxImageAge: Duration.days(3) }],
        removalPolicy: RemovalPolicy.DESTROY,
        emptyOnDelete: true,
      });
    this.fixtures = repo("Fixtures");
    this.scoring = repo("Scoring");
  }
}
