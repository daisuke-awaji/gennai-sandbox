import * as cdk from "aws-cdk-lib";
import { Construct } from "constructs";
import { NetworkConstruct } from "./constructs/network";
import { NetworkFirewallConstruct } from "./constructs/network-firewall";
import { VpcEndpointsConstruct } from "./constructs/vpc-endpoints";
import { CognitoConstruct } from "./constructs/cognito";
import { SageMakerStudioConstruct } from "./constructs/sagemaker-studio";
import { LauncherLambdaConstruct } from "./constructs/launcher-lambda";

export interface GennaiSandboxStackProps extends cdk.StackProps {
  /** VPC CIDR block (default: 10.0.0.0/16) */
  vpcCidr?: string;

  /** Domains to allow outbound access to via Network Firewall */
  allowedDomains?: string[];

  /** Cognito domain prefix for hosted UI */
  cognitoDomainPrefix?: string;

  /** Maximum concurrent Code Editor spaces */
  maxConcurrentSpaces?: number;

  /** SageMaker instance type for Code Editor */
  instanceType?: string;

  /** Idle timeout in minutes before auto-shutdown */
  idleTimeoutMinutes?: number;
}

export class GennaiSandboxStack extends cdk.Stack {
  constructor(
    scope: Construct,
    id: string,
    props: GennaiSandboxStackProps = {}
  ) {
    super(scope, id, props);

    const allowedDomains = props.allowedDomains ?? [
      // AWS services (for endpoints not covered by VPC Endpoints)
      ".amazonaws.com",

      // Python packages
      ".pypi.org",
      "files.pythonhosted.org",

      // Node.js packages
      "registry.npmjs.org",

      // GitHub
      "github.com",
      ".github.com",
      ".githubusercontent.com",

      // Claude Code / Anthropic
      ".anthropic.com",

      // VS Code extensions / Code Editor
      ".vscode-cdn.net",
      ".open-vsx.org",
      "open-vsx.org",

      // Common CDN / package registries
      ".cloudfront.net",
      ".rubygems.org",
      ".crates.io",
    ];

    // ============================================================
    // 1. Network (VPC, Subnets, NAT, Security Groups)
    // ============================================================
    const network = new NetworkConstruct(this, "Network", {
      vpcCidr: props.vpcCidr,
    });

    // ============================================================
    // 2. Network Firewall (FQDN whitelist)
    // ============================================================
    new NetworkFirewallConstruct(this, "NetworkFirewall", {
      vpc: network.vpc,
      firewallSubnets: network.firewallSubnets,
      privateSubnets: network.privateSubnets,
      publicSubnets: network.publicSubnets,
      allowedDomains,
    });

    // ============================================================
    // 3. VPC Endpoints (AWS services via PrivateLink)
    // ============================================================
    new VpcEndpointsConstruct(this, "VpcEndpoints", {
      vpc: network.vpc,
      privateSubnets: network.privateSubnets,
      securityGroup: network.vpcEndpointSecurityGroup,
    });

    // ============================================================
    // 4. Cognito (User Pool, Groups)
    // ============================================================
    const cognito = new CognitoConstruct(this, "Cognito", {
      domainPrefix: props.cognitoDomainPrefix,
    });

    // ============================================================
    // 5. SageMaker Studio Domain (VPC Only)
    // ============================================================
    const sagemakerStudio = new SageMakerStudioConstruct(
      this,
      "SageMakerStudio",
      {
        vpc: network.vpc,
        privateSubnets: network.privateSubnets,
        securityGroup: network.sagemakerSecurityGroup,
      }
    );

    // ============================================================
    // 6. Launcher Lambda + API Gateway
    // ============================================================
    new LauncherLambdaConstruct(this, "Launcher", {
      domain: sagemakerStudio.domain,
      userPool: cognito.userPool,
      executionRole: sagemakerStudio.executionRole,
      maxConcurrentSpaces: props.maxConcurrentSpaces,
      instanceType: props.instanceType,
      idleTimeoutMinutes: props.idleTimeoutMinutes,
    });
  }
}
