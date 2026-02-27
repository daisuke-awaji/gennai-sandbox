import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as iam from "aws-cdk-lib/aws-iam";
import * as sagemaker from "aws-cdk-lib/aws-sagemaker";
import { Construct } from "constructs";

export interface SageMakerStudioConstructProps {
  vpc: ec2.IVpc;
  privateSubnets: ec2.ISubnet[];
  securityGroup: ec2.ISecurityGroup;
}

export class SageMakerStudioConstruct extends Construct {
  public readonly domain: sagemaker.CfnDomain;
  public readonly executionRole: iam.Role;

  constructor(
    scope: Construct,
    id: string,
    props: SageMakerStudioConstructProps
  ) {
    super(scope, id);

    // SageMaker Execution Role
    this.executionRole = new iam.Role(this, "ExecutionRole", {
      assumedBy: new iam.ServicePrincipal("sagemaker.amazonaws.com"),
      description: "Execution role for SageMaker Code Editor sandbox spaces",
    });

    // Bedrock access for Claude Code
    this.executionRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "BedrockAccess",
        effect: iam.Effect.ALLOW,
        actions: [
          "bedrock:InvokeModel",
          "bedrock:InvokeModelWithResponseStream",
          "bedrock:ListFoundationModels",
          "bedrock:GetFoundationModel",
        ],
        resources: ["*"],
      })
    );

    // S3 access for workspace data
    this.executionRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "S3Access",
        effect: iam.Effect.ALLOW,
        actions: [
          "s3:GetObject",
          "s3:PutObject",
          "s3:DeleteObject",
          "s3:ListBucket",
          "s3:GetBucketLocation",
        ],
        resources: ["*"],
      })
    );

    // CloudWatch Logs access
    this.executionRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "CloudWatchLogsAccess",
        effect: iam.Effect.ALLOW,
        actions: [
          "logs:CreateLogGroup",
          "logs:CreateLogStream",
          "logs:PutLogEvents",
          "logs:DescribeLogStreams",
        ],
        resources: ["*"],
      })
    );

    // ECR access (for custom images if needed)
    this.executionRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "EcrAccess",
        effect: iam.Effect.ALLOW,
        actions: [
          "ecr:GetAuthorizationToken",
          "ecr:BatchGetImage",
          "ecr:GetDownloadUrlForLayer",
          "ecr:BatchCheckLayerAvailability",
        ],
        resources: ["*"],
      })
    );

    // KMS access for encryption
    this.executionRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "KmsAccess",
        effect: iam.Effect.ALLOW,
        actions: [
          "kms:Decrypt",
          "kms:Encrypt",
          "kms:GenerateDataKey",
          "kms:DescribeKey",
        ],
        resources: ["*"],
      })
    );

    // SageMaker Studio Domain (VPC Only mode)
    this.domain = new sagemaker.CfnDomain(this, "Domain", {
      domainName: "gennai-sandbox",
      authMode: "IAM",
      vpcId: props.vpc.vpcId,
      subnetIds: props.privateSubnets.map((s) => s.subnetId),
      appNetworkAccessType: "VpcOnly",
      defaultUserSettings: {
        executionRole: this.executionRole.roleArn,
        securityGroups: [props.securityGroup.securityGroupId],
        defaultLandingUri: "studio::",
        studioWebPortal: "ENABLED",
      },
      defaultSpaceSettings: {
        executionRole: this.executionRole.roleArn,
        securityGroups: [props.securityGroup.securityGroupId],
      },
    });

    new cdk.CfnOutput(this, "DomainId", {
      value: this.domain.attrDomainId,
      description: "SageMaker Studio Domain ID",
    });

    new cdk.CfnOutput(this, "DomainUrl", {
      value: this.domain.attrUrl,
      description: "SageMaker Studio Domain URL",
    });
  }
}
