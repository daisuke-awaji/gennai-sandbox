import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as networkfirewall from "aws-cdk-lib/aws-networkfirewall";
import * as logs from "aws-cdk-lib/aws-logs";
import { Construct } from "constructs";

export interface NetworkFirewallConstructProps {
  vpc: ec2.IVpc;
  firewallSubnets: ec2.ISubnet[];
  privateSubnets: ec2.ISubnet[];
  publicSubnets: ec2.ISubnet[];
  allowedDomains: string[];
}

export class NetworkFirewallConstruct extends Construct {
  public readonly firewall: networkfirewall.CfnFirewall;

  constructor(
    scope: Construct,
    id: string,
    props: NetworkFirewallConstructProps
  ) {
    super(scope, id);

    // Stateful rule group: FQDN allowlist (TLS SNI + HTTP Host)
    const domainAllowListRuleGroup = new networkfirewall.CfnRuleGroup(
      this,
      "DomainAllowListRuleGroup",
      {
        capacity: 100,
        ruleGroupName: `gennai-sandbox-domain-allow-list`,
        type: "STATEFUL",
        ruleGroup: {
          ruleVariables: {
            ipSets: {
              HOME_NET: {
                definition: [props.vpc.vpcId ? "10.0.0.0/16" : "10.0.0.0/16"],
              },
            },
          },
          rulesSource: {
            rulesSourceList: {
              generatedRulesType: "ALLOWLIST",
              targetTypes: ["TLS_SNI", "HTTP_HOST"],
              targets: props.allowedDomains,
            },
          },
        },
      }
    );

    // Stateful rule group: Allow established TCP connections for allowed domains
    const icmpRuleGroup = new networkfirewall.CfnRuleGroup(
      this,
      "IcmpDropRuleGroup",
      {
        capacity: 10,
        ruleGroupName: `gennai-sandbox-drop-icmp`,
        type: "STATEFUL",
        ruleGroup: {
          rulesSource: {
            statefulRules: [
              {
                action: "DROP",
                header: {
                  destination: "ANY",
                  destinationPort: "ANY",
                  source: "ANY",
                  sourcePort: "ANY",
                  protocol: "ICMP",
                  direction: "ANY",
                },
                ruleOptions: [
                  {
                    keyword: "sid",
                    settings: ["1"],
                  },
                ],
              },
            ],
          },
        },
      }
    );

    // Firewall Policy
    const firewallPolicy = new networkfirewall.CfnFirewallPolicy(
      this,
      "FirewallPolicy",
      {
        firewallPolicyName: `gennai-sandbox-firewall-policy`,
        firewallPolicy: {
          statelessDefaultActions: ["aws:forward_to_sfe"],
          statelessFragmentDefaultActions: ["aws:forward_to_sfe"],
          statefulRuleGroupReferences: [
            {
              resourceArn: domainAllowListRuleGroup.attrRuleGroupArn,
              priority: 1,
            },
            {
              resourceArn: icmpRuleGroup.attrRuleGroupArn,
              priority: 2,
            },
          ],
          statefulEngineOptions: {
            ruleOrder: "STRICT_ORDER",
          },
          statefulDefaultActions: ["aws:drop_established"],
        },
      }
    );

    // Network Firewall
    this.firewall = new networkfirewall.CfnFirewall(this, "Firewall", {
      firewallName: `gennai-sandbox-firewall`,
      firewallPolicyArn: firewallPolicy.attrFirewallPolicyArn,
      vpcId: props.vpc.vpcId,
      subnetMappings: props.firewallSubnets.map((subnet) => ({
        subnetId: subnet.subnetId,
      })),
      deleteProtection: false,
      subnetChangeProtection: false,
      firewallPolicyChangeProtection: false,
    });

    // CloudWatch Logs for alert and flow logging
    const alertLogGroup = new logs.LogGroup(this, "AlertLogGroup", {
      logGroupName: "/aws/network-firewall/gennai-sandbox/alert",
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const flowLogGroup = new logs.LogGroup(this, "FlowLogGroup", {
      logGroupName: "/aws/network-firewall/gennai-sandbox/flow",
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    new networkfirewall.CfnLoggingConfiguration(this, "FirewallLogging", {
      firewallArn: this.firewall.ref,
      loggingConfiguration: {
        logDestinationConfigs: [
          {
            logDestination: {
              logGroup: alertLogGroup.logGroupName,
            },
            logDestinationType: "CloudWatchLogs",
            logType: "ALERT",
          },
          {
            logDestination: {
              logGroup: flowLogGroup.logGroupName,
            },
            logDestinationType: "CloudWatchLogs",
            logType: "FLOW",
          },
        ],
      },
    });

    // Routing: Private subnets → Firewall endpoints
    // Network Firewall endpoint IDs are in "az:vpce-xxx" format
    props.privateSubnets.forEach((subnet, index) => {
      const endpointId = cdk.Fn.select(
        index,
        this.firewall.attrEndpointIds
      );
      const vpceId = cdk.Fn.select(1, cdk.Fn.split(":", endpointId));

      new ec2.CfnRoute(this, `PrivateToFirewallRoute${index}`, {
        routeTableId: subnet.routeTable.routeTableId,
        destinationCidrBlock: "0.0.0.0/0",
        vpcEndpointId: vpceId,
      });
    });

    // Routing: Return traffic from Public subnets → Firewall endpoints
    // This ensures symmetric routing for return packets
    props.publicSubnets.forEach((subnet, index) => {
      const endpointId = cdk.Fn.select(
        index,
        this.firewall.attrEndpointIds
      );
      const vpceId = cdk.Fn.select(1, cdk.Fn.split(":", endpointId));

      props.privateSubnets.forEach((privateSubnet, pIndex) => {
        new ec2.CfnRoute(
          this,
          `PublicReturnRoute${index}Az${pIndex}`,
          {
            routeTableId: subnet.routeTable.routeTableId,
            destinationCidrBlock: privateSubnet.ipv4CidrBlock,
            vpcEndpointId: vpceId,
          }
        );
      });
    });
  }
}
