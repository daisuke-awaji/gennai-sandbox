import * as cdk from "aws-cdk-lib";
import * as apigateway from "aws-cdk-lib/aws-apigateway";
import * as cognito from "aws-cdk-lib/aws-cognito";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as lambdaNodejs from "aws-cdk-lib/aws-lambda-nodejs";
import * as logs from "aws-cdk-lib/aws-logs";
import * as sagemaker from "aws-cdk-lib/aws-sagemaker";
import { Construct } from "constructs";
import * as path from "path";

export interface LauncherLambdaConstructProps {
  domain: sagemaker.CfnDomain;
  userPool: cognito.UserPool;
  executionRole: iam.Role;
  maxConcurrentSpaces?: number;
  instanceType?: string;
  idleTimeoutMinutes?: number;
}

export class LauncherLambdaConstruct extends Construct {
  public readonly api: apigateway.RestApi;
  public readonly launcherFunction: lambdaNodejs.NodejsFunction;

  constructor(
    scope: Construct,
    id: string,
    props: LauncherLambdaConstructProps
  ) {
    super(scope, id);

    const maxConcurrentSpaces = props.maxConcurrentSpaces ?? 10;
    const instanceType = props.instanceType ?? "ml.t3.medium";
    const idleTimeoutMinutes = props.idleTimeoutMinutes ?? 60;

    // Lambda Function
    this.launcherFunction = new lambdaNodejs.NodejsFunction(
      this,
      "LauncherFunction",
      {
        functionName: "gennai-sandbox-launcher",
        entry: path.join(__dirname, "..", "lambda", "launcher", "index.ts"),
        handler: "handler",
        runtime: lambda.Runtime.NODEJS_20_X,
        architecture: lambda.Architecture.ARM_64,
        timeout: cdk.Duration.minutes(5),
        memorySize: 256,
        environment: {
          DOMAIN_ID: props.domain.attrDomainId,
          MAX_CONCURRENT_SPACES: String(maxConcurrentSpaces),
          INSTANCE_TYPE: instanceType,
          SAGEMAKER_EXECUTION_ROLE_ARN: props.executionRole.roleArn,
          IDLE_TIMEOUT_MINUTES: String(idleTimeoutMinutes),
          POWERTOOLS_SERVICE_NAME: "gennai-sandbox-launcher",
          POWERTOOLS_LOG_LEVEL: "INFO",
        },
        logRetention: logs.RetentionDays.ONE_MONTH,
        bundling: {
          minify: true,
          sourceMap: true,
          externalModules: ["@aws-sdk/*"],
          target: "node20",
        },
      }
    );

    // SageMaker permissions
    this.launcherFunction.addToRolePolicy(
      new iam.PolicyStatement({
        sid: "SageMakerSpaceManagement",
        effect: iam.Effect.ALLOW,
        actions: [
          "sagemaker:DescribeSpace",
          "sagemaker:CreateSpace",
          "sagemaker:DeleteSpace",
          "sagemaker:ListSpaces",
          "sagemaker:UpdateSpace",
        ],
        resources: [
          `arn:aws:sagemaker:${cdk.Stack.of(this).region}:${cdk.Stack.of(this).account}:space/${props.domain.attrDomainId}/*`,
        ],
      })
    );

    this.launcherFunction.addToRolePolicy(
      new iam.PolicyStatement({
        sid: "SageMakerAppManagement",
        effect: iam.Effect.ALLOW,
        actions: [
          "sagemaker:DescribeApp",
          "sagemaker:CreateApp",
          "sagemaker:DeleteApp",
          "sagemaker:ListApps",
        ],
        resources: [
          `arn:aws:sagemaker:${cdk.Stack.of(this).region}:${cdk.Stack.of(this).account}:app/${props.domain.attrDomainId}/*`,
        ],
      })
    );

    this.launcherFunction.addToRolePolicy(
      new iam.PolicyStatement({
        sid: "SageMakerUserProfileManagement",
        effect: iam.Effect.ALLOW,
        actions: [
          "sagemaker:CreatePresignedDomainUrl",
          "sagemaker:DescribeUserProfile",
          "sagemaker:CreateUserProfile",
          "sagemaker:ListUserProfiles",
        ],
        resources: [
          `arn:aws:sagemaker:${cdk.Stack.of(this).region}:${cdk.Stack.of(this).account}:user-profile/${props.domain.attrDomainId}/*`,
        ],
      })
    );

    // ListSpaces requires domain-level access
    this.launcherFunction.addToRolePolicy(
      new iam.PolicyStatement({
        sid: "SageMakerDomainAccess",
        effect: iam.Effect.ALLOW,
        actions: [
          "sagemaker:ListSpaces",
          "sagemaker:ListApps",
          "sagemaker:ListUserProfiles",
        ],
        resources: ["*"],
      })
    );

    // Allow passing the SageMaker execution role
    this.launcherFunction.addToRolePolicy(
      new iam.PolicyStatement({
        sid: "IamPassRole",
        effect: iam.Effect.ALLOW,
        actions: ["iam:PassRole"],
        resources: [props.executionRole.roleArn],
        conditions: {
          StringEquals: {
            "iam:PassedToService": "sagemaker.amazonaws.com",
          },
        },
      })
    );

    // API Gateway
    const apiLogGroup = new logs.LogGroup(this, "ApiAccessLog", {
      logGroupName: "/aws/apigateway/gennai-sandbox",
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    this.api = new apigateway.RestApi(this, "Api", {
      restApiName: "gennai-sandbox-api",
      description: "API for launching SageMaker Code Editor sandbox spaces",
      deployOptions: {
        stageName: "v1",
        loggingLevel: apigateway.MethodLoggingLevel.INFO,
        accessLogDestination: new apigateway.LogGroupLogDestination(
          apiLogGroup
        ),
        accessLogFormat: apigateway.AccessLogFormat.jsonWithStandardFields(),
        throttlingRateLimit: 10,
        throttlingBurstLimit: 5,
        metricsEnabled: true,
        tracingEnabled: true,
      },
      defaultCorsPreflightOptions: {
        allowOrigins: apigateway.Cors.ALL_ORIGINS,
        allowMethods: apigateway.Cors.ALL_METHODS,
        allowHeaders: [
          "Content-Type",
          "Authorization",
          "X-Amz-Date",
          "X-Api-Key",
        ],
      },
    });

    // Cognito Authorizer
    const authorizer = new apigateway.CognitoUserPoolsAuthorizer(
      this,
      "CognitoAuthorizer",
      {
        cognitoUserPools: [props.userPool],
        authorizerName: "gennai-sandbox-authorizer",
        identitySource: "method.request.header.Authorization",
      }
    );

    const lambdaIntegration = new apigateway.LambdaIntegration(
      this.launcherFunction,
      {
        proxy: true,
      }
    );

    // POST /sandbox/launch
    const sandboxResource = this.api.root.addResource("sandbox");
    const launchResource = sandboxResource.addResource("launch");
    launchResource.addMethod("POST", lambdaIntegration, {
      authorizer,
      authorizationType: apigateway.AuthorizationType.COGNITO,
    });

    // GET /sandbox/status
    const statusResource = sandboxResource.addResource("status");
    statusResource.addMethod("GET", lambdaIntegration, {
      authorizer,
      authorizationType: apigateway.AuthorizationType.COGNITO,
    });

    // DELETE /sandbox/stop
    const stopResource = sandboxResource.addResource("stop");
    stopResource.addMethod("DELETE", lambdaIntegration, {
      authorizer,
      authorizationType: apigateway.AuthorizationType.COGNITO,
    });

    new cdk.CfnOutput(this, "ApiUrl", {
      value: this.api.url,
      description: "Sandbox Launcher API URL",
    });
  }
}
