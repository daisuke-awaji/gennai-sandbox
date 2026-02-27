import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import { Construct } from "constructs";

export interface NetworkConstructProps {
  vpcCidr?: string;
}

export class NetworkConstruct extends Construct {
  public readonly vpc: ec2.Vpc;
  public readonly privateSubnets: ec2.ISubnet[];
  public readonly firewallSubnets: ec2.ISubnet[];
  public readonly publicSubnets: ec2.ISubnet[];
  public readonly sagemakerSecurityGroup: ec2.SecurityGroup;
  public readonly vpcEndpointSecurityGroup: ec2.SecurityGroup;
  public readonly natGateways: Record<string, ec2.CfnNatGateway>;

  constructor(scope: Construct, id: string, props: NetworkConstructProps = {}) {
    super(scope, id);

    const vpcCidr = props.vpcCidr ?? "10.0.0.0/16";

    // VPC with 3 subnet types, NAT disabled (we create NAT GWs manually)
    this.vpc = new ec2.Vpc(this, "Vpc", {
      ipAddresses: ec2.IpAddresses.cidr(vpcCidr),
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [
        {
          cidrMask: 24,
          name: "Public",
          subnetType: ec2.SubnetType.PUBLIC,
        },
        {
          cidrMask: 24,
          name: "Firewall",
          subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
        },
        {
          cidrMask: 24,
          name: "Private",
          subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
        },
      ],
    });

    this.publicSubnets = this.vpc.publicSubnets;
    this.firewallSubnets = this.vpc.selectSubnets({
      subnetGroupName: "Firewall",
    }).subnets;
    this.privateSubnets = this.vpc.selectSubnets({
      subnetGroupName: "Private",
    }).subnets;

    // NAT Gateways in public subnets (one per AZ)
    this.natGateways = {};
    this.publicSubnets.forEach((subnet, index) => {
      const eip = new ec2.CfnEIP(this, `NatEip${index}`, {
        domain: "vpc",
      });
      const natGw = new ec2.CfnNatGateway(this, `NatGateway${index}`, {
        allocationId: eip.attrAllocationId,
        subnetId: subnet.subnetId,
      });
      natGw.addDependency(eip);
      this.natGateways[subnet.availabilityZone] = natGw;
    });

    // Firewall subnets → NAT Gateway (default route)
    this.firewallSubnets.forEach((subnet, index) => {
      const natGw = this.natGateways[subnet.availabilityZone];
      new ec2.CfnRoute(this, `FirewallToNatRoute${index}`, {
        routeTableId: subnet.routeTable.routeTableId,
        destinationCidrBlock: "0.0.0.0/0",
        natGatewayId: natGw.ref,
      });
    });

    // SageMaker Security Group
    this.sagemakerSecurityGroup = new ec2.SecurityGroup(this, "SageMakerSG", {
      vpc: this.vpc,
      description: "Security group for SageMaker Code Editor spaces",
      allowAllOutbound: false,
    });

    this.sagemakerSecurityGroup.addEgressRule(
      ec2.Peer.anyIpv4(),
      ec2.Port.tcp(443),
      "Allow HTTPS outbound"
    );

    // NFS for EFS (SageMaker internal communication)
    this.sagemakerSecurityGroup.addIngressRule(
      this.sagemakerSecurityGroup,
      ec2.Port.tcp(2049),
      "Allow NFS from self"
    );
    this.sagemakerSecurityGroup.addEgressRule(
      this.sagemakerSecurityGroup,
      ec2.Port.tcp(2049),
      "Allow NFS to self"
    );

    // Allow all TCP from self (SageMaker inter-app communication)
    this.sagemakerSecurityGroup.addIngressRule(
      this.sagemakerSecurityGroup,
      ec2.Port.allTcp(),
      "Allow all TCP from self"
    );
    this.sagemakerSecurityGroup.addEgressRule(
      this.sagemakerSecurityGroup,
      ec2.Port.allTcp(),
      "Allow all TCP to self"
    );

    // VPC Endpoint Security Group
    this.vpcEndpointSecurityGroup = new ec2.SecurityGroup(
      this,
      "VpcEndpointSG",
      {
        vpc: this.vpc,
        description: "Security group for VPC Endpoints",
        allowAllOutbound: false,
      }
    );

    this.vpcEndpointSecurityGroup.addIngressRule(
      ec2.Peer.ipv4(vpcCidr),
      ec2.Port.tcp(443),
      "Allow HTTPS from VPC"
    );

    // Tags
    cdk.Tags.of(this.vpc).add("Name", "gennai-sandbox-vpc");
  }
}
