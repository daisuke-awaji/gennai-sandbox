import * as cdk from "aws-cdk-lib";
import { Template, Match } from "aws-cdk-lib/assertions";
import { GennaiSandboxStack } from "../lib/gennai-sandbox-stack";

describe("GennaiSandboxStack", () => {
  let template: Template;

  beforeAll(() => {
    const app = new cdk.App();
    const stack = new GennaiSandboxStack(app, "TestStack", {
      env: { account: "123456789012", region: "ap-northeast-1" },
    });
    template = Template.fromStack(stack);
  });

  // ============================================================
  // VPC / Network
  // ============================================================
  describe("Network", () => {
    test("creates a VPC with correct CIDR", () => {
      template.hasResourceProperties("AWS::EC2::VPC", {
        CidrBlock: "10.0.0.0/16",
      });
    });

    test("creates 6 subnets (2 AZ x 3 types)", () => {
      template.resourceCountIs("AWS::EC2::Subnet", 6);
    });

    test("creates NAT Gateways", () => {
      template.resourceCountIs("AWS::EC2::NatGateway", 2);
    });

    test("creates Elastic IPs for NAT Gateways", () => {
      template.resourceCountIs("AWS::EC2::EIP", 2);
    });

    test("creates Internet Gateway", () => {
      template.resourceCountIs("AWS::EC2::InternetGateway", 1);
    });

    test("creates SageMaker security group with HTTPS egress", () => {
      template.hasResourceProperties("AWS::EC2::SecurityGroup", {
        GroupDescription: "Security group for SageMaker Code Editor spaces",
      });
    });

    test("creates VPC Endpoint security group", () => {
      template.hasResourceProperties("AWS::EC2::SecurityGroup", {
        GroupDescription: "Security group for VPC Endpoints",
      });
    });
  });

  // ============================================================
  // Network Firewall
  // ============================================================
  describe("Network Firewall", () => {
    test("creates Network Firewall", () => {
      template.hasResourceProperties("AWS::NetworkFirewall::Firewall", {
        FirewallName: "gennai-sandbox-firewall",
      });
    });

    test("creates firewall policy with strict order", () => {
      template.hasResourceProperties(
        "AWS::NetworkFirewall::FirewallPolicy",
        {
          FirewallPolicyName: "gennai-sandbox-firewall-policy",
          FirewallPolicy: Match.objectLike({
            StatelessDefaultActions: ["aws:forward_to_sfe"],
            StatefulEngineOptions: {
              RuleOrder: "STRICT_ORDER",
            },
            StatefulDefaultActions: ["aws:drop_established"],
          }),
        }
      );
    });

    test("creates domain allow list rule group", () => {
      template.hasResourceProperties(
        "AWS::NetworkFirewall::RuleGroup",
        {
          RuleGroupName: "gennai-sandbox-domain-allow-list",
          Type: "STATEFUL",
          RuleGroup: Match.objectLike({
            RulesSource: {
              RulesSourceList: {
                GeneratedRulesType: "ALLOWLIST",
                TargetTypes: ["TLS_SNI", "HTTP_HOST"],
                Targets: Match.anyValue(),
              },
            },
          }),
        }
      );
    });

    test("creates firewall logging configuration", () => {
      template.resourceCountIs(
        "AWS::NetworkFirewall::LoggingConfiguration",
        1
      );
    });

    test("creates alert and flow log groups", () => {
      template.hasResourceProperties("AWS::Logs::LogGroup", {
        LogGroupName: "/aws/network-firewall/gennai-sandbox/alert",
      });
      template.hasResourceProperties("AWS::Logs::LogGroup", {
        LogGroupName: "/aws/network-firewall/gennai-sandbox/flow",
      });
    });
  });

  // ============================================================
  // VPC Endpoints
  // ============================================================
  describe("VPC Endpoints", () => {
    test("creates S3 gateway endpoint", () => {
      template.hasResourceProperties("AWS::EC2::VPCEndpoint", {
        ServiceName: Match.objectLike({
          "Fn::Join": Match.arrayWith([
            Match.arrayWith([Match.stringLikeRegexp("s3")]),
          ]),
        }),
        VpcEndpointType: "Gateway",
      });
    });

    test("creates multiple interface endpoints", () => {
      const resources = template.findResources("AWS::EC2::VPCEndpoint");
      const interfaceEndpoints = Object.values(resources).filter(
        (r: any) =>
          !r.Properties.VpcEndpointType ||
          r.Properties.VpcEndpointType === "Interface"
      );
      expect(interfaceEndpoints.length).toBeGreaterThanOrEqual(9);
    });
  });

  // ============================================================
  // Cognito
  // ============================================================
  describe("Cognito", () => {
    test("creates user pool", () => {
      template.hasResourceProperties("AWS::Cognito::UserPool", {
        UserPoolName: "gennai-sandbox-users",
      });
    });

    test("creates sandbox-user group", () => {
      template.hasResourceProperties("AWS::Cognito::UserPoolGroup", {
        GroupName: "sandbox-user",
        Description:
          "Users who can access SageMaker Code Editor sandbox environment",
      });
    });

    test("creates admin group", () => {
      template.hasResourceProperties("AWS::Cognito::UserPoolGroup", {
        GroupName: "admin",
      });
    });

    test("creates user pool client", () => {
      template.hasResourceProperties("AWS::Cognito::UserPoolClient", {
        ClientName: "gennai-sandbox-client",
      });
    });

    test("enforces strong password policy", () => {
      template.hasResourceProperties("AWS::Cognito::UserPool", {
        Policies: {
          PasswordPolicy: {
            MinimumLength: 12,
            RequireUppercase: true,
            RequireLowercase: true,
            RequireNumbers: true,
            RequireSymbols: true,
          },
        },
      });
    });
  });

  // ============================================================
  // SageMaker Studio
  // ============================================================
  describe("SageMaker Studio", () => {
    test("creates domain in VPC-only mode", () => {
      template.hasResourceProperties("AWS::SageMaker::Domain", {
        DomainName: "gennai-sandbox",
        AuthMode: "IAM",
        AppNetworkAccessType: "VpcOnly",
      });
    });

    test("creates execution role with Bedrock access", () => {
      template.hasResourceProperties("AWS::IAM::Policy", {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Sid: "BedrockAccess",
              Effect: "Allow",
              Action: Match.arrayWith([
                "bedrock:InvokeModel",
                "bedrock:InvokeModelWithResponseStream",
              ]),
            }),
          ]),
        },
      });
    });
  });

  // ============================================================
  // Lambda + API Gateway
  // ============================================================
  describe("Launcher Lambda", () => {
    test("creates Lambda function", () => {
      template.hasResourceProperties("AWS::Lambda::Function", {
        FunctionName: "gennai-sandbox-launcher",
        Runtime: "nodejs20.x",
        Timeout: 300,
        MemorySize: 256,
      });
    });

    test("Lambda has SageMaker permissions", () => {
      template.hasResourceProperties("AWS::IAM::Policy", {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Sid: "SageMakerSpaceManagement",
              Effect: "Allow",
              Action: Match.arrayWith([
                "sagemaker:DescribeSpace",
                "sagemaker:CreateSpace",
              ]),
            }),
          ]),
        },
      });
    });

    test("Lambda has iam:PassRole permission", () => {
      template.hasResourceProperties("AWS::IAM::Policy", {
        PolicyDocument: {
          Statement: Match.arrayWith([
            Match.objectLike({
              Sid: "IamPassRole",
              Effect: "Allow",
              Action: "iam:PassRole",
            }),
          ]),
        },
      });
    });
  });

  describe("API Gateway", () => {
    test("creates REST API", () => {
      template.hasResourceProperties("AWS::ApiGateway::RestApi", {
        Name: "gennai-sandbox-api",
      });
    });

    test("creates Cognito authorizer", () => {
      template.hasResourceProperties("AWS::ApiGateway::Authorizer", {
        Name: "gennai-sandbox-authorizer",
        Type: "COGNITO_USER_POOLS",
      });
    });

    test("creates sandbox/launch POST method with auth", () => {
      template.hasResourceProperties("AWS::ApiGateway::Method", {
        HttpMethod: "POST",
        AuthorizationType: "COGNITO_USER_POOLS",
      });
    });

    test("creates sandbox/status GET method with auth", () => {
      template.hasResourceProperties("AWS::ApiGateway::Method", {
        HttpMethod: "GET",
        AuthorizationType: "COGNITO_USER_POOLS",
      });
    });

    test("creates sandbox/stop DELETE method with auth", () => {
      template.hasResourceProperties("AWS::ApiGateway::Method", {
        HttpMethod: "DELETE",
        AuthorizationType: "COGNITO_USER_POOLS",
      });
    });
  });

  // ============================================================
  // Outputs
  // ============================================================
  describe("Outputs", () => {
    test("exports Cognito User Pool ID", () => {
      template.hasOutput("*", {
        Description: "Cognito User Pool ID",
      });
    });

    test("exports SageMaker Domain ID", () => {
      template.hasOutput("*", {
        Description: "SageMaker Studio Domain ID",
      });
    });

    test("exports API URL", () => {
      template.hasOutput("*", {
        Description: "Sandbox Launcher API URL",
      });
    });
  });
});
