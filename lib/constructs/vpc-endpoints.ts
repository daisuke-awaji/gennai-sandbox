import * as ec2 from "aws-cdk-lib/aws-ec2";
import { Construct } from "constructs";

export interface VpcEndpointsConstructProps {
  vpc: ec2.IVpc;
  privateSubnets: ec2.ISubnet[];
  securityGroup: ec2.ISecurityGroup;
}

export class VpcEndpointsConstruct extends Construct {
  constructor(
    scope: Construct,
    id: string,
    props: VpcEndpointsConstructProps
  ) {
    super(scope, id);

    // Interface VPC Endpoints (PrivateLink)
    const interfaceEndpoints: {
      id: string;
      service: ec2.InterfaceVpcEndpointAwsService;
    }[] = [
      {
        id: "SageMakerApi",
        service: ec2.InterfaceVpcEndpointAwsService.SAGEMAKER_API,
      },
      {
        id: "SageMakerRuntime",
        service: ec2.InterfaceVpcEndpointAwsService.SAGEMAKER_RUNTIME,
      },
      {
        id: "BedrockRuntime",
        service: ec2.InterfaceVpcEndpointAwsService.BEDROCK_RUNTIME,
      },
      {
        id: "Bedrock",
        service: ec2.InterfaceVpcEndpointAwsService.BEDROCK,
      },
      {
        id: "CloudWatchLogs",
        service: ec2.InterfaceVpcEndpointAwsService.CLOUDWATCH_LOGS,
      },
      {
        id: "CloudWatch",
        service: ec2.InterfaceVpcEndpointAwsService.CLOUDWATCH_MONITORING,
      },
      {
        id: "Sts",
        service: ec2.InterfaceVpcEndpointAwsService.STS,
      },
      {
        id: "Ssm",
        service: ec2.InterfaceVpcEndpointAwsService.SSM,
      },
      {
        id: "SsmMessages",
        service: ec2.InterfaceVpcEndpointAwsService.SSM_MESSAGES,
      },
      {
        id: "Ecr",
        service: ec2.InterfaceVpcEndpointAwsService.ECR,
      },
      {
        id: "EcrDocker",
        service: ec2.InterfaceVpcEndpointAwsService.ECR_DOCKER,
      },
      {
        id: "Kms",
        service: ec2.InterfaceVpcEndpointAwsService.KMS,
      },
    ];

    for (const endpoint of interfaceEndpoints) {
      new ec2.InterfaceVpcEndpoint(this, endpoint.id, {
        vpc: props.vpc,
        service: endpoint.service,
        subnets: { subnets: props.privateSubnets },
        securityGroups: [props.securityGroup],
        privateDnsEnabled: true,
      });
    }

    // S3 Gateway Endpoint (no cost, uses route table)
    new ec2.GatewayVpcEndpoint(this, "S3", {
      vpc: props.vpc,
      service: ec2.GatewayVpcEndpointAwsService.S3,
      subnets: [{ subnets: props.privateSubnets }],
    });

    // DynamoDB Gateway Endpoint
    new ec2.GatewayVpcEndpoint(this, "DynamoDB", {
      vpc: props.vpc,
      service: ec2.GatewayVpcEndpointAwsService.DYNAMODB,
      subnets: [{ subnets: props.privateSubnets }],
    });
  }
}
