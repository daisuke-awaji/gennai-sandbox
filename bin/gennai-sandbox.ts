#!/usr/bin/env node
import "source-map-support/register";
import * as cdk from "aws-cdk-lib";
import { GennaiSandboxStack } from "../lib/gennai-sandbox-stack";

const app = new cdk.App();

const env: cdk.Environment = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: process.env.CDK_DEFAULT_REGION,
};

new GennaiSandboxStack(app, "GennaiSandboxStack", {
  env,
  description:
    "Gennai Sandbox - SageMaker Code Editor with Cognito auth and Network Firewall FQDN filtering",

  // Configurable via cdk.json context or -c flag
  vpcCidr: app.node.tryGetContext("vpcCidr") ?? "10.0.0.0/16",
  cognitoDomainPrefix: app.node.tryGetContext("cognitoDomainPrefix"),
  maxConcurrentSpaces:
    parseInt(app.node.tryGetContext("maxConcurrentSpaces") ?? "10", 10),
  instanceType:
    app.node.tryGetContext("instanceType") ?? "ml.t3.medium",
  idleTimeoutMinutes:
    parseInt(app.node.tryGetContext("idleTimeoutMinutes") ?? "60", 10),
  allowedDomains: app.node.tryGetContext("allowedDomains"),
});

app.synth();
