import * as cdk from "aws-cdk-lib";
import * as cognito from "aws-cdk-lib/aws-cognito";
import { Construct } from "constructs";

export interface CognitoConstructProps {
  domainPrefix?: string;
}

export class CognitoConstruct extends Construct {
  public readonly userPool: cognito.UserPool;
  public readonly userPoolClient: cognito.UserPoolClient;
  public readonly sandboxGroup: cognito.CfnUserPoolGroup;
  public readonly adminGroup: cognito.CfnUserPoolGroup;

  constructor(
    scope: Construct,
    id: string,
    props: CognitoConstructProps = {}
  ) {
    super(scope, id);

    this.userPool = new cognito.UserPool(this, "UserPool", {
      userPoolName: "gennai-sandbox-users",
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      autoVerify: { email: true },
      passwordPolicy: {
        minLength: 12,
        requireUppercase: true,
        requireLowercase: true,
        requireDigits: true,
        requireSymbols: true,
      },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      mfa: cognito.Mfa.OPTIONAL,
      mfaSecondFactor: {
        sms: false,
        otp: true,
      },
      standardThreatProtectionMode:
        cognito.StandardThreatProtectionMode.FULL_FUNCTION,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // sandbox-user グループ: Code Editor アクセス権限
    this.sandboxGroup = new cognito.CfnUserPoolGroup(this, "SandboxGroup", {
      userPoolId: this.userPool.userPoolId,
      groupName: "sandbox-user",
      description:
        "Users who can access SageMaker Code Editor sandbox environment",
      precedence: 10,
    });

    // admin グループ: sandbox-user の管理権限
    this.adminGroup = new cognito.CfnUserPoolGroup(this, "AdminGroup", {
      userPoolId: this.userPool.userPoolId,
      groupName: "admin",
      description: "Administrators who can manage sandbox user access",
      precedence: 1,
    });

    this.userPoolClient = this.userPool.addClient("SandboxClient", {
      userPoolClientName: "gennai-sandbox-client",
      authFlows: {
        userSrp: true,
        userPassword: false,
      },
      generateSecret: false,
      accessTokenValidity: cdk.Duration.hours(1),
      idTokenValidity: cdk.Duration.hours(1),
      refreshTokenValidity: cdk.Duration.days(30),
      preventUserExistenceErrors: true,
    });

    if (props.domainPrefix) {
      this.userPool.addDomain("Domain", {
        cognitoDomain: {
          domainPrefix: props.domainPrefix,
        },
      });
    }

    new cdk.CfnOutput(this, "UserPoolId", {
      value: this.userPool.userPoolId,
      description: "Cognito User Pool ID",
    });

    new cdk.CfnOutput(this, "UserPoolClientId", {
      value: this.userPoolClient.userPoolClientId,
      description: "Cognito User Pool Client ID",
    });
  }
}
