# 源内 Sandbox (Gennai Sandbox)

SageMaker Code Editor + Claude Code を Cognito 認証で保護し、VPC Network Firewall で FQDN ベースのアウトバウンド通信制御を実現する CDK プロジェクト。

## Architecture

```
┌─────────────────────────────────────────────────────────────────────┐
│                              VPC (10.0.0.0/16)                      │
│                                                                     │
│  ┌──────────────────────┐                                           │
│  │   Private Subnets     │  SageMaker Code Editor Spaces            │
│  │   (10.0.4.0/24, etc.) │  ← ENI created per Space                │
│  └──────────┬────────────┘                                          │
│             │                                                       │
│             │  AWS Services → VPC Endpoints (PrivateLink)           │
│             │  Internet     ↓                                       │
│  ┌──────────▼────────────┐                                          │
│  │   Firewall Subnets    │  AWS Network Firewall                    │
│  │   (10.0.2.0/24, etc.) │  FQDN Allowlist (TLS SNI filtering)     │
│  └──────────┬────────────┘                                          │
│             │  ✅ Allowed domains only                              │
│  ┌──────────▼────────────┐                                          │
│  │   Public Subnets      │  NAT Gateway → Internet Gateway          │
│  │   (10.0.0.0/24, etc.) │                                          │
│  └───────────────────────┘                                          │
└─────────────────────────────────────────────────────────────────────┘

┌───────────────────┐     ┌───────────────────┐     ┌─────────────┐
│  Cognito UserPool  │────▶│  API Gateway       │────▶│  Lambda      │
│  (sandbox-user grp)│     │  + Authorizer      │     │  (Launcher)  │
└───────────────────┘     └───────────────────┘     └──────┬──────┘
                                                           │
                                                    SageMaker API
                                                    DescribeSpace
                                                    CreateSpace
                                                    CreateApp
                                                    CreatePresignedDomainUrl
```

## Components

| Component | Description |
|-----------|-------------|
| **VPC** | 3 subnet types × 2 AZs (Private, Firewall, Public) |
| **Network Firewall** | FQDN whitelist filtering (TLS SNI + HTTP Host) |
| **VPC Endpoints** | Bedrock, SageMaker, S3, CloudWatch, STS, SSM, ECR, KMS |
| **Cognito** | User Pool with `sandbox-user` and `admin` groups |
| **SageMaker Studio** | Domain in VPC-only mode with Code Editor |
| **Lambda** | Space lifecycle management (create/start/stop) + presigned URL |
| **API Gateway** | REST API with Cognito authorizer |

## API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/sandbox/launch` | Code Editor の起動（未作成の場合は自動作成）+ 署名付きURL返却 |
| `GET` | `/sandbox/status` | Space / App の状態確認 |
| `DELETE` | `/sandbox/stop` | Code Editor の停止 |

All endpoints require a valid Cognito JWT token with `sandbox-user` group membership.

## Prerequisites

- Node.js 20+
- AWS CLI configured
- AWS CDK CLI (`npm install -g aws-cdk`)

## Configuration

`cdk.json` で以下のパラメータを設定できます：

| Parameter | Default | Description |
|-----------|---------|-------------|
| `vpcCidr` | `10.0.0.0/16` | VPC CIDR block |
| `maxConcurrentSpaces` | `10` | 同時起動可能な Space 数の上限 |
| `instanceType` | `ml.t3.medium` | Code Editor のインスタンスタイプ |
| `idleTimeoutMinutes` | `60` | アイドルタイムアウト（分） |
| `cognitoDomainPrefix` | - | Cognito hosted UI ドメインプレフィックス |
| `allowedDomains` | See stack | Network Firewall で許可するドメインリスト |

### Default Allowed Domains

```
.amazonaws.com          # AWS services
.pypi.org               # Python packages
files.pythonhosted.org  # Python packages
registry.npmjs.org      # Node.js packages
github.com              # GitHub
.github.com             # GitHub
.githubusercontent.com  # GitHub
.anthropic.com          # Claude Code / Anthropic
.vscode-cdn.net         # VS Code extensions
.open-vsx.org           # VS Code extensions
.cloudfront.net         # CDN
```

## Deploy

```bash
# Install dependencies
npm install

# Bootstrap (first time only)
npx cdk bootstrap

# Deploy
npx cdk deploy

# Deploy with custom parameters
npx cdk deploy -c instanceType=ml.t3.large -c maxConcurrentSpaces=5
```

## Usage

### 1. ユーザー作成と権限付与

```bash
# Cognito にユーザーを作成
aws cognito-idp admin-create-user \
  --user-pool-id <USER_POOL_ID> \
  --username user@example.com \
  --user-attributes Name=email,Value=user@example.com

# sandbox-user グループに追加
aws cognito-idp admin-add-user-to-group \
  --user-pool-id <USER_POOL_ID> \
  --username user@example.com \
  --group-name sandbox-user
```

### 2. Code Editor 起動

```bash
# 認証トークン取得
TOKEN=$(aws cognito-idp initiate-auth \
  --auth-flow USER_PASSWORD_AUTH \
  --client-id <CLIENT_ID> \
  --auth-parameters USERNAME=user@example.com,PASSWORD=<PASSWORD> \
  --query 'AuthenticationResult.IdToken' --output text)

# Code Editor 起動
curl -X POST https://<API_URL>/v1/sandbox/launch \
  -H "Authorization: $TOKEN"

# ステータス確認
curl https://<API_URL>/v1/sandbox/status \
  -H "Authorization: $TOKEN"

# 停止
curl -X DELETE https://<API_URL>/v1/sandbox/stop \
  -H "Authorization: $TOKEN"
```

## Development

```bash
# Build
npm run build

# Test
npm test

# Watch mode
npm run watch

# CDK synth (CloudFormation template 出力)
npx cdk synth
```

## Cost Estimation (Tokyo Region)

| Component | Estimated Monthly Cost |
|-----------|----------------------|
| Network Firewall (1 endpoint) | ~$285/month |
| NAT Gateway (2x) | ~$90/month |
| VPC Endpoints (12 Interface) | ~$120/month |
| SageMaker Code Editor (ml.t3.medium, per user) | ~$0.05/hour |
| API Gateway | Pay per request |
| Lambda | Pay per invocation |
| Cognito | Free tier (50,000 MAU) |

**Note**: Network Firewall の固定コストが最も大きいため、利用規模に応じて検討してください。

## License

MIT

